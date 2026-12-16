import type { Mongo } from "meteor/mongo";

/** Client-only: keeps published documents and queued Method calls on the device across reloads and offline periods. */
export namespace Offline {
  interface StartOptions {
    /** Collections whose Minimongo contents are copied to the device and loaded back on the next start. */
    collections?: readonly Mongo.Collection<any>[];
    /** Names of the Methods whose calls are recorded until the server answers. They must be idempotent. */
    methods?: readonly string[];
    /**
     * Names of the publications whose subscriptions are ready from the copy while the connection is down. They must always
     * become ready: return a cursor or `[]`, or call `this.ready()`, `this.stop()` or `this.error()`.
     */
    subscriptions?: readonly string[];
    /** How long, in milliseconds, a subscription made ready from the copy is waited for once the connection is back. Defaults to 30000; `Infinity` waits forever. */
    readyTimeout?: number;
  }

  /** The error as stored on the device, and the shape of the error a listener receives (a `Meteor.Error` or `Error` fits). */
  interface CallError {
    error?: unknown;
    reason?: string;
    message?: string;
    details?: unknown;
  }

  interface PendingCall {
    id: string;
    name: string;
    /** Parsed back from the EJSON copy. */
    args: unknown[];
    /** Milliseconds since the Unix epoch, strictly increasing: calls made in the same millisecond keep their order. */
    queuedAt: number;
    status: "pending";
  }

  interface FailedCall {
    id: string;
    name: string;
    /** Parsed back from the EJSON copy. */
    args: unknown[];
    /** Milliseconds since the Unix epoch, strictly increasing: calls made in the same millisecond keep their order. */
    queuedAt: number;
    status: "failed";
    error: CallError;
  }

  type Call = PendingCall | FailedCall;

  interface CallEvent {
    id: string;
    name: string;
  }

  interface EventMap {
    /** A call to an allowed Method has been recorded. */
    "method.queued": CallEvent;
    /** The server answered without error; the record is gone. */
    "method.done": CallEvent;
    /** The server rejected the call (or its stub threw with `throwStubExceptions`); the record is kept with its error. */
    "method.failed": CallEvent & { error: CallError };
    /** The app dropped a recorded call. */
    "method.dropped": { id: string };
    /** The copy is loaded and the recorded calls are queued, on start and on user change. */
    ready: { userId: string | null; calls: number; documents: number };
  }

  type EventType = keyof EventMap;

  type Event<T extends EventType = EventType> = { [K in T]: EventMap[K] & { type: K } }[T];

  interface Registration {
    stop(): void;
  }

  /** Call once at client startup, before subscribing. Resolves once the copy is in Minimongo. */
  function start(options?: StartOptions): Promise<void>;

  function on<T extends EventType>(type: T, listener: (event: Event<T>) => unknown): Registration;

  /** Recorded calls the server has not answered yet, oldest first. */
  function pending(): Promise<PendingCall[]>;

  /** Recorded calls that failed (rejected by the server or thrown by a stub with `throwStubExceptions`), oldest first. */
  function failed(): Promise<FailedCall[]>;

  /** Forgets a recorded call. A call still in flight is not cancelled, only not replayed after a reload. */
  function drop(id: string): Promise<void>;

  /** Empties the current user's copy: documents and recorded calls. */
  function clear(): Promise<void>;
}
