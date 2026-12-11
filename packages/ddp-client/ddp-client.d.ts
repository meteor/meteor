import type { Meteor, Subscription } from 'meteor/meteor';
import type { EJSONable, EJSONableProperty } from 'meteor/ejson';
import type { DDPCommon } from 'meteor/ddp-common';

export namespace DDP {
  type Argument = EJSONable | EJSONableProperty;
  type Result = EJSONable | EJSONable[] | EJSONableProperty | EJSONableProperty[];

  interface SubscriptionCallbacks {
    onReady?: (() => void) | undefined;
    onStop?: ((error?: Error | Meteor.Error) => void) | undefined;
  }

  type SubscriptionCallback = (() => void) | SubscriptionCallbacks;
  type MethodCallback<Result> = (
    error: Error | Meteor.Error | undefined,
    result?: Result
  ) => void;

  type MethodHandler = {
    bivarianceHack(this: DDPCommon.MethodInvocation, ...args: unknown[]): unknown;
  }["bivarianceHack"];

  /**
   * The promise returned by `applyAsync`. On the client it also carries
   * `stubPromise` (the stub's return value) and `serverPromise` (which settles
   * like the returned promise).
   */
  type ApplyAsyncPromise<T> = Promise<T> & {
    stubPromise?: Promise<T | undefined> | undefined;
    serverPromise?: Promise<T> | undefined;
  };

  interface DDPStatic {
    subscribe(name: string, ...args: Argument[]): Meteor.SubscriptionHandleWithId;
    subscribe(name: string, ...args: [...Argument[], SubscriptionCallback]): Meteor.SubscriptionHandleWithId;
    call<Result extends DDP.Result = DDP.Result>(method: string, ...parameters: [...Argument[], MethodCallback<Result>]): void;
    call<Result extends DDP.Result = DDP.Result>(method: string, ...parameters: Argument[]): Result | undefined | Promise<Result>;
    callAsync<Result extends DDP.Result = DDP.Result>(method: string, ...parameters: Argument[]): Promise<Result>;
    apply<Result extends DDP.Result = DDP.Result>(
      method: string,
      args: ReadonlyArray<Argument>,
      options?: Meteor.MethodApplyOptions<Result>,
      callback?: MethodCallback<Result>
    ): Result;
    /**
     * Invoke a method passing an array of arguments. Resolves to the server's
     * result when `returnServerResultPromise` is set and no callback is given.
     */
    applyAsync<Result extends DDP.Result = DDP.Result>(
      method: string,
      args: ReadonlyArray<Argument>,
      options: Meteor.MethodApplyOptions<Result> & {
        returnServerResultPromise: true;
        returnStubValue?: false | undefined;
      },
      callback?: null
    ): ApplyAsyncPromise<Result>;
    /**
     * Invoke a method passing an array of arguments. On the client, without
     * `returnServerResultPromise`, and whenever a callback is given, the promise
     * resolves to `undefined` (or the stub's result with `returnStubValue`).
     */
    applyAsync<Result extends DDP.Result = DDP.Result>(
      method: string,
      args: ReadonlyArray<Argument>,
      callback: MethodCallback<Result>
    ): ApplyAsyncPromise<Result | undefined>;
    applyAsync<Result extends DDP.Result = DDP.Result>(
      method: string,
      args: ReadonlyArray<Argument>,
      options?: Meteor.MethodApplyOptions<Result>,
      callback?: MethodCallback<Result> | null
    ): ApplyAsyncPromise<Result | undefined>;
    methods<T extends {[K in keyof T]: MethodHandler }>(methods: T): void;
    subscribe(name: string, ...rest: unknown[]): Meteor.SubscriptionHandleWithId;
    call<Result = unknown>(method: string, ...parameters: unknown[]): Result | undefined | Promise<Result>;
    callAsync<Result = unknown>(method: string, ...parameters: unknown[]): Promise<Result>;
    apply<Result = unknown>(method: string, ...parameters: unknown[]): Result;
    status(): DDPStatus;
    reconnect(): void;
    /** Disconnect from the server. */
    disconnect(options?: Meteor.DisconnectOptions): void;
    close(): void;
    onReconnect: (() => void | Promise<void>) | null;
  }

  function _allSubscriptionsReady(): boolean;

  /**
   * The method invocation (`this` inside a method or method stub) that is
   * currently running, or `undefined` outside one.
   */
  var _CurrentMethodInvocation: Meteor.EnvironmentVariable<
    DDPCommon.MethodInvocation | undefined
  >;

  /** @deprecated Alias of `DDP._CurrentMethodInvocation`. */
  var _CurrentInvocation: Meteor.EnvironmentVariable<
    DDPCommon.MethodInvocation | undefined
  >;

  /**
   * (Server only) The subscription (`this` inside a publish function) that is
   * currently running, or `undefined` outside one.
   */
  var _CurrentPublicationInvocation: Meteor.EnvironmentVariable<
    | (Subscription & {
        /** The publication's name; `undefined` for universal (`null`-named) publications. */
        readonly _name: string | undefined;
      })
    | undefined
  >;

  type Status = 'connected' | 'connecting' | 'failed' | 'waiting' | 'offline';

  interface DDPStatus {
    connected: boolean;
    status: Status;
    retryCount: number;
    retryTime?: number | undefined;
    reason?: string | undefined;
  }

  function connect(url: string, options?: { retry?: boolean }): DDPStatic;

  function onReconnect(callback: (connection: DDPStatic) => void | Promise<void>): {
    stop(): void;
  };
}
