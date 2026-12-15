# Websocket Compression in Meteor

::: warning
Modifying websocket compression settings without understanding your application's DDP messaging patterns can negatively impact performance. Before changing these settings, you should:
- Use [Meteor DevTools Evolved](https://chromewebstore.google.com/detail/meteor-devtools-evolved/ibniinmoafhgbifjojidlagmggecmpgf) or your browser's Network tab to monitor WebSocket traffic
- Analyze your DDP message frequency and payload sizes  
- Test changes in a staging environment with realistic data and user load
:::

Meteor's stream server uses the permessage-deflate extension for websocket compression by default. While compression can help reduce bandwidth usage, it may impact performance in reactivity-intensive applications due to the computational overhead of compressing numerous DDP messages.

## Configuration

### Disabling Compression

You can disable websocket compression by setting the `SERVER_WEBSOCKET_COMPRESSION` environment variable to `false`:

```bash
SERVER_WEBSOCKET_COMPRESSION=false
```

### Custom Compression Settings

To customize compression settings, set `SERVER_WEBSOCKET_COMPRESSION` to a JSON string with your desired configuration:

```bash
# Example with custom settings
SERVER_WEBSOCKET_COMPRESSION='{"threshold": 2048, "level": 1}'
```

Available configuration options:

- `threshold`: Minimum message size (in bytes) before compression is applied (default: 1024)
- `level`: Compression level (0-9, where 0=none, 1=fastest, 9=best compression)
- `memLevel`: Memory level (1-9, lower uses less memory)
- `noContextTakeover`: When true, compressor resets for each message (default: true)
- `maxWindowBits`: Window size for compression (9-15, lower uses less memory)

## Configuration Examples

Here are recommended configurations for different types of applications:

### High-Frequency Updates / Real-Time Dashboard

For applications with frequent small updates (e.g., real-time dashboards, trading platforms):

```bash
# Disable compression for optimal performance with small, frequent updates
SERVER_WEBSOCKET_COMPRESSION=false
```

### Large Data Transfers

For applications transferring large datasets (e.g., file sharing, data visualization):

```bash
# Optimize for large data transfers
SERVER_WEBSOCKET_COMPRESSION='{"threshold": 1024, "level": 6, "memLevel": 8}'
```

### Memory-Constrained Environment

For deployments with limited memory resources:

```bash
# Minimize memory usage while maintaining compression
SERVER_WEBSOCKET_COMPRESSION='{"threshold": 2048, "level": 1, "memLevel": 1, "maxWindowBits": 9}'
```

### Balanced Configuration

For typical applications with mixed message sizes:

```bash
# Balance between compression and performance
SERVER_WEBSOCKET_COMPRESSION='{"threshold": 1536, "level": 3, "memLevel": 4}'
```

## Verifying Compression Status

You can check if compression is enabled through the Meteor shell:

```javascript
Meteor.server.stream_server.server.options.faye_server_options.extensions
```

Results interpretation:
- `[]` (empty array): Compression is disabled
- `[{}]` (array with object): Compression is enabled

## Performance Considerations

- For apps with high message throughput or frequent small updates, disabling compression may improve performance
- Large message payloads may benefit from compression, especially over slower network connections
- Consider monitoring CPU usage and response times when adjusting compression settings

## Default Configuration

When enabled, the default configuration uses:
- Compression threshold: 1024 bytes
- Compression level: Z_BEST_SPEED (fastest)
- Memory level: Z_MIN_MEMLEVEL (minimum memory usage)
- Context takeover: Disabled
- Window bits: Z_MIN_WINDOWBITS (minimum window size)

## Limits on incoming compressed messages

When compression is on, the server decompresses each incoming message before DDP reads it. A small compressed message can decompress to many times its size, so the server limits how much memory decompression uses. These limits apply to the default `sockjs` transport.

| Setting | Default | What it limits |
| --- | --- | --- |
| `SERVER_WEBSOCKET_MAX_INFLATED_BYTES` | `67108863` (about 64 MiB) | The decompressed size of one message. |
| `SERVER_WEBSOCKET_INFLATE_BUDGET_BYTES` | `268435452` (about 256 MiB) | The decompressed data that all connections hold at the same time while their messages decompress. |

Each connection decompresses one message at a time. Messages that arrive in the meantime wait in a queue for that connection, compressed or not. The two queue limits come from `SERVER_WEBSOCKET_MAX_INFLATED_BYTES`:

- The waiting messages can hold at most `SERVER_WEBSOCKET_MAX_INFLATED_BYTES` bytes, counted at the size they arrived. The default is about 64 MiB.
- At most one message per KiB of `SERVER_WEBSOCKET_MAX_INFLATED_BYTES` can wait, rounded up. The default is 65,536 messages.

Set each variable to a positive whole number of bytes. Any other value makes the server throw an error that names the variable when it sets up compression at startup.

When a message reaches a limit, the server closes that connection with a WebSocket close code and a reason that names the limit. A message that decompresses past `SERVER_WEBSOCKET_MAX_INFLATED_BYTES` gets code `1009` (message too big). The budget and queue limits get code `1008` (policy violation). Meteor clients then reconnect.

### Find which limit closed a connection

The client receives the close code and reason in the WebSocket `close` event. Each reason names one limit:

| Close code | Close reason | Limit reached |
| --- | --- | --- |
| `1009` | `permessage-deflate: Inflated WebSocket message exceeds the maximum size` | One message decompressed past `SERVER_WEBSOCKET_MAX_INFLATED_BYTES`. |
| `1008` | `permessage-deflate: Inflated WebSocket message exceeds the inflate budget` | The messages decompressing on all connections together passed `SERVER_WEBSOCKET_INFLATE_BUDGET_BYTES`. |
| `1008` | `permessage-deflate: WebSocket messages waiting to inflate exceed the queue message limit` | Too many messages waited on one connection. |
| `1008` | `permessage-deflate: WebSocket messages waiting to inflate exceed the queue byte limit` | The messages waiting on one connection held too many bytes. |

The WebSocket library also rejects any message larger than 67,108,863 bytes, before or after decompression. It closes the connection with code `1009` and the reason `WebSocket frame length too large`. Raising `SERVER_WEBSOCKET_MAX_INFLATED_BYTES` does not change that limit.

### When valid traffic reaches a limit

The budget is shared by all connections. The default holds four messages of about 64 MiB at once. If five clients each send a 60 MiB message at the same moment, the server closes at least one of them. The connection that pushes the total over the budget is the one that closes, and it may not be the client that sent the largest message. Small DDP messages hold the budget only while they decompress, so they rarely reach it.

The queue fills when a client sends compressed messages faster than the server decompresses them, even when each message is small. A client that writes more than 65,536 messages in one burst can reach the queue message limit, because the server decompresses them one at a time.

The budget counts a message only while it decompresses. Once a message is decompressed, Meteor parses it and its memory is freed later, so the server's memory is not capped at the budget. When several clients keep sending messages close to 64 MiB, memory can grow to several times the budget. Size the server for that, or lower `SERVER_WEBSOCKET_MAX_INFLATED_BYTES`.

### Change the limits

- If several clients send large messages at the same time, raise `SERVER_WEBSOCKET_INFLATE_BUDGET_BYTES`. The server can then hold that much decompressed data at once, so make sure it has the memory.
- If a client sends bursts larger than the queue allows, raise `SERVER_WEBSOCKET_MAX_INFLATED_BYTES`. Both queue limits grow with it. The largest message stays at 67,108,863 bytes, because the WebSocket library rejects anything larger.
- On a server with little memory, lower `SERVER_WEBSOCKET_MAX_INFLATED_BYTES`. The largest message and both queue limits shrink with it.
- To serve connections without decompressing incoming messages, set `SERVER_WEBSOCKET_COMPRESSION=false`. None of these limits apply then, and messages use more bandwidth.

```bash
# Let eight messages of about 64 MiB decompress at the same time
SERVER_WEBSOCKET_INFLATE_BUDGET_BYTES=536870904
```
