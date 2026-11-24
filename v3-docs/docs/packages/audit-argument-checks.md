# Audit Argument Checks


This package causes Meteor to require that all arguments passed to methods and
publish functions are [checked](../api/check.md). Any method that does not pass each
one of its arguments to `check` will throw an error, which will be logged on the
server and which will appear to the client as a
`500 Internal server error`. This is a simple way to help ensure that your
app has complete check coverage.

Methods and publish functions that do not need to validate their arguments can
simply run `check(arguments, [Match.Any])` to satisfy the
`audit-argument-checks` coverage checker.

## Async methods and publications

An async method or publication can call `check()` after an `await`. Meteor
runs the audit after the handler's promise settles, so a `check()` that runs
after an `await` counts.

If the handler completes successfully and an argument is still unchecked, the
audit fails with the same error as for a synchronous handler.

If the handler itself rejects, Meteor preserves that error. The audit does not
replace it, so the client and your server logs see the handler's own error, for
example a `403` from a failed login.

```js
Meteor.methods({
  async rename(id, name) {
    check(id, String);
    const doc = await Items.findOneAsync(id);
    check(name, String); // counts, even though it runs after an await
    await Items.updateAsync(doc._id, { $set: { name } });
  },
});
```
