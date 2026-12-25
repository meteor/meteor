import { expect, test } from '@rstest/core';
import { runtimeContext } from './runtime-context.js';

const side = runtimeContext.isServer ? 'server' : 'client';

test(`colocated transitive meteor import selects real Meteor host: ${side}`, () => {
  expect(runtimeContext.isTest || runtimeContext.isAppTest).toBe(true);
  expect(Number(runtimeContext.isServer) + Number(runtimeContext.isClient)).toBe(1);
});
