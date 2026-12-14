# Background Jobs

After reading this article, you'll know:

1. Which options exist today for running background jobs in a Meteor 3 app.
2. What each option needs and how it behaves when several app instances run at once.
3. How to check that a recurring job runs once when two instances are running.

A background job is work the server does outside a Method call or a publication: sending a digest email every morning, retrying a failed webhook, or cleaning up old documents. Meteor core does not include a jobs API. This page presents the options the community uses, side by side. The order is not a ranking.

[[toc]]

## What to look for

A timer such as `Meteor.setInterval` works while you run one instance. Once you run several instances, every instance runs the timer and the job runs once per instance. Each option below solves that in a different way, so compare them on these points:

- **What it needs.** Meteor apps already have MongoDB. Some options need Redis or PostgreSQL as well.
- **How one instance claims a job.** Either the instances elect one of them to run all jobs, or every instance competes for each job and the datastore decides the winner.
- **What happens when a job throws.** Some options retry, some record the error and wait for the next run.
- **What happens when the process dies mid-job.** The job can be lost (at-most-once) or run again (at-least-once). If it can run again, the job function has to be safe to run twice.
- **Its declared Meteor 3 status.** This page quotes what each project states. It is not a test result.

## Overview

| Option | Type | Needs | Multi-instance model | Declared Meteor 3 status |
|---|---|---|---|---|
| [`msavin:sjobs`](#msavin-sjobs) | Meteor package, job queue | MongoDB | One instance runs all jobs | `api.versionsFrom(['2.8.1', '3.0.1'])` |
| [`wildhart:jobs`](#wildhart-jobs) | Meteor package, job queue | MongoDB | One instance runs all jobs | `api.versionsFrom(['2.8.1', '3.0'])` |
| [`quave:synced-cron`](#quave-synced-cron) | Meteor package, cron | MongoDB | Instances compete for each run | `api.versionsFrom(['2.12', '3.0.3'])` |
| [`ostrio:cron-jobs`](#ostrio-cron-jobs) | Meteor package, timers and cron | MongoDB, Redis or PostgreSQL | Instances compete for each run | `api.versionsFrom(['2.14', '3.2'])` |
| [Agenda](#agenda) | npm package, job queue | MongoDB, PostgreSQL or Redis | Instances compete for each job | Not Meteor-specific |
| [BullMQ](#bullmq) | npm package, job queue | Redis, or PostgreSQL | Workers compete for each job | Not Meteor-specific |

The details below were read from each project's documentation and source in December 2026. Check the linked sources for the current behavior.

## Meteor packages

### `msavin:sjobs` {#msavin-sjobs}

[Steve Jobs](https://github.com/msavin/SteveJobs) is a jobs queue that stores jobs, their history and their results in MongoDB.

- **Needs:** MongoDB.
- **Several instances:** one instance is active and runs the jobs. The active instance updates a timestamp in MongoDB, and another instance takes over when that timestamp is older than `maxWait` (5 minutes by default). Development mode assumes a single instance; see `disableDevelopmentMode` in [`Jobs.configure`](https://github.com/msavin/SteveJobs/blob/master/DOCUMENTATION.md#jobsconfigure).
- **When a job fails:** with `autoRetry` (on by default), failed jobs are retried when a new instance takes control. A job can also call `this.reschedule()` itself.
- **When the process dies mid-job:** not documented.
- **Recurring jobs:** a job schedules its next run with `this.replicate()`, and `singular: true` prevents a second pending copy.
- **Meteor 3:** version 5.0 states async/await support for Meteor 3.0 and later.

### `wildhart:jobs` {#wildhart-jobs}

[`wildhart:jobs`](https://github.com/wildhart/meteor.jobs) is a jobs queue inspired by `msavin:sjobs`, with a similar API. It keeps no job history.

- **Needs:** MongoDB.
- **Several instances:** one instance is in control and runs the jobs. Another instance takes over when the one in control has been quiet for `maxWait` (5 minutes by default). Each instance needs a unique server id: two instances started with the same `setServerId` both run every job. `dontRunJobs` keeps the queue off an instance, so that dedicated instances run the jobs.
- **When a job fails:** the `retries` option sets how many times a job runs again when its function throws. The default is 0.
- **When the process dies mid-job:** by default the job stays `executing` and never runs again (at-most-once). `requeueOnTakeover` and `maxExecutionTime` are opt-in settings that run such jobs again (at-least-once). See [Crash recovery](https://github.com/wildhart/meteor.jobs#crash-recovery).
- **Recurring jobs:** a job schedules its next run with `this.reschedule()`.
- **Meteor 3:** version 2.x states support for Meteor 2.8.1 and later, including Meteor 3.

### `quave:synced-cron` {#quave-synced-cron}

[`quave:synced-cron`](https://github.com/quavedev/meteor-packages/tree/main/synced-cron) runs functions on a schedule. It is a cron system, not a queue: you cannot enqueue a job with arguments. It is the maintained fork of `percolate:synced-cron`.

- **Needs:** MongoDB.
- **Several instances:** every instance schedules every job. When a run is due, each instance inserts a document into the `cronHistory` collection, which has a unique index on the job name and the intended time. The first insert wins and the other instances skip that run.
- **When a job fails:** the error is saved in `cronHistory` and passed to `onError`. The job is not retried; it runs again at its next scheduled time.
- **When the process dies mid-job:** that run is not repeated. On startup, an instance marks unfinished runs of other processes as terminated when they are older than `blockedJobTimeoutMs` (30 minutes by default).
- **Overlapping runs:** a run is skipped while the previous run of the same job is unfinished, unless `allowParallelExecution` is set.
- **Meteor 3:** the README states compatibility with Meteor 2.12 and later.

### `ostrio:cron-jobs` {#ostrio-cron-jobs}

[`ostrio:cron-jobs`](https://github.com/veliovgroup/josk/blob/master/docs/meteor.md) is the Meteor package of [JoSk](https://github.com/veliovgroup/josk) (`josk` on npm). Its API mirrors `setTimeout` and `setInterval`, and it supports cron expressions with the `cron-parser` package.

- **Needs:** MongoDB, Redis or PostgreSQL, through an adapter. The MongoDB adapter can use Meteor's own database connection.
- **Several instances:** leases and atomic claims in the datastore give each due run to one instance.
- **When a job fails:** an error caught from the handler goes to `onError` and completes that run.
- **When the process dies mid-job:** it depends on the method. `setInterval` is at-least-once: when a run does not finish within `zombieTime` (15 minutes by default), another instance can run it again. `setTimeout` and `setImmediate` are at-most-once: the task is removed before the handler runs. See [Execution semantics](https://github.com/veliovgroup/josk#execution-semantics).
- **Meteor 3:** the package states support for Meteor 2.14 and later and 3.2 and later.

## npm packages

Agenda and BullMQ are general Node.js libraries. They are not written for Meteor and declare no Meteor version. Install them with `meteor npm install` and start them from server code.

### Agenda {#agenda}

[Agenda](https://github.com/agenda/agenda) is a job scheduling library with a pluggable backend. Version 6 is ESM-only.

- **Needs:** MongoDB, PostgreSQL or Redis, with the matching `@agendajs/*-backend` package. With the MongoDB backend it can use the database the app already has.
- **Several instances:** an instance locks a job before running it, and the other instances leave locked jobs alone. `every()` creates a single job even when several instances call it at startup.
- **When a job fails:** retries are opt-in. A job definition can set a `backoff` strategy with a maximum number of retries.
- **When the process dies mid-job:** the lock expires after `lockLifetime` (10 minutes by default) and the job can run again. See [Multiple job processors](https://github.com/agenda/agenda#multiple-job-processors).

### BullMQ {#bullmq}

[BullMQ](https://docs.bullmq.io) is a job queue with separate `Queue` and `Worker` classes, so the instances that add jobs and the processes that run them can be different.

- **Needs:** Redis or a compatible server. For production, its documentation asks for Redis persistence and the `noeviction` memory policy. A PostgreSQL backend is also available; the documentation calls Redis the default and most tested backend.
- **Several instances:** each worker locks the job it takes and renews the lock while it works.
- **When a job fails:** retries are opt-in, with the `attempts` and `backoff` job options.
- **When the process dies mid-job:** the lock is not renewed and the job becomes [stalled](https://docs.bullmq.io/guide/workers/stalled-jobs). A stalled job goes back to waiting and another worker runs it again, or it is marked as failed once it reaches its maximum number of stalls.
- **Recurring jobs:** [`upsertJobScheduler`](https://docs.bullmq.io/guide/job-schedulers) creates or updates a scheduler by id without duplicating it, so every instance can call it at startup.

## Example: a recurring job on two instances

This example runs one app as two instances that share a database, and checks that a job scheduled every minute runs once per minute, not twice. It uses `quave:synced-cron` because it needs the least code. That is not a recommendation: you can run the same check with any option above.

Create an app and add the package:

```bash
meteor create --minimal jobs-example
cd jobs-example
meteor add quave:synced-cron
```

Replace `server/main.js` with:

```js
import { Meteor } from 'meteor/meteor';
import { SyncedCron } from 'meteor/quave:synced-cron';

SyncedCron.add({
  name: 'Send daily digest',
  schedule: (parser) => parser.text('every 1 minute'),
  job: async () => {
    console.log(`Digest sent by process ${process.pid}`);
  },
});

Meteor.startup(async () => {
  await SyncedCron.start();
});
```

Start the first instance. In development it also starts MongoDB, on the app port plus one:

```bash
meteor run --port 3000
```

In a second terminal, start a second instance that uses the first instance's database:

::: code-group

```bash [macOS and Linux]
MONGO_URL=mongodb://127.0.0.1:3001/meteor METEOR_LOCAL_DIR=.meteor/local-2 meteor run --port 4000
```

```powershell [Windows PowerShell]
$env:MONGO_URL = "mongodb://127.0.0.1:3001/meteor"
$env:METEOR_LOCAL_DIR = ".meteor/local-2"
meteor run --port 4000
```

:::

`METEOR_LOCAL_DIR` gives the second instance its own build directory, so both can run from the same app folder.

Each minute, one terminal logs `Digest sent by process` followed by its process id, and the other logs a line containing `Not running "Send daily digest" again for the same intendedAt`. Which instance runs the job can change from one minute to the next.

Stop the second instance: the first one runs the job every minute. The first instance also runs the development MongoDB, so keep that one running.

To see the problem the package solves, add `Meteor.setInterval(() => console.log('Plain timer fired'), 60000);` to `server/main.js`. Both terminals log that message every minute.

This example was tested with Meteor 3.6.2 and `quave:synced-cron` 2.4.0.

## Related pages

- [Performance improvements](/performance/performance-improvement#reoccurring-jobs) explains why recurring jobs can move to a separate app.
- [Sharing code and data between Meteor apps](/tutorials/multiple-meteor-apps/index) covers which app should own scheduled jobs.
- The [Meteor 3 migration guide](https://v3-migration-docs.meteor.com/guide/package-replacements#scheduling-background-jobs) maps `percolate:synced-cron` to its replacement.
