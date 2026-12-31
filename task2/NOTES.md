1. Root cause

The new /receipts/:id/pdf route in v2.14.0 leaks database connections. It takes a client from the pool and runs BEGIN, but on two paths it never commits or releases it:

Receipt not found: if (!rows.length) return res.status(404).end(); returns before COMMIT and client.release().
PDF render fails: renderPdf() throws, there is no try/finally, so COMMIT and client.release() are skipped.

Each of these requests leaves one connection stuck "idle in transaction" forever. The nightly receipt-reminder job calls this route for every ride of the last 30 days, so it hit both paths many times and used up every connection. After that, all other endpoints wait 30 seconds for a connection and fail.

Evidence:

Metrics: database connections went from 31 to 100 (the limit), and idle in transaction from 0 to 94.
pg_stat_activity: 94 sessions idle in transaction, all with the same query, SELECT * FROM receipts WHERE id = $1 AND user_id = $2, which is the query in the new route.
Timing: those sessions have been stuck for about 19m40s at 02:01, so they started around 01:41. The job started at 01:30 and p95 started climbing at 01:42.
Logs: GET /receipts/88213/pdf 404 and GET /receipts/90117/pdf 500 ... Invalid date value for field "issued_at" (pdf-render) are the two leaking paths.
Logs: /bookings, /rides/search and /rides/412/book fail at about 30,000 ms with timeout exceeded when trying to connect, and Postgres reports too many clients already.
Not a load problem: API CPU dropped from 22% to 9% and database CPU from 15% to 12%. The pods are waiting, not working.
Changelog: v2.14.0 (deployed 18:05) added this endpoint. The job at 01:30 was its first heavy use.
Sizing: 5 pods x 20 pool connections = 100 = max_connections, so there was no headroom.
2. Next 15 minutes, in order

Step 1. Stop the job so it stops creating new leaks (assuming it runs as a Kubernetes CronJob):

bash
kubectl patch cronjob receipt-reminder -n <namespace> -p '{"spec":{"suspend":true}}'
kubectl get jobs -n <namespace>
kubectl delete job <receipt-reminder-job-name> -n <namespace>

Step 2. Kill the stuck sessions to free the database:

sql
SELECT pg_terminate_backend(pid)
FROM pg_stat_activity
WHERE state = 'idle in transaction'
  AND state_change < now() - interval '1 minute'
  AND query LIKE 'SELECT * FROM receipts%';

Step 3. Roll back to v2.13.2 (revision 41):

bash
kubectl rollout undo deployment/rides-api --to-revision=41 -n <namespace>
kubectl rollout status deployment/rides-api -n <namespace>

This removes the leaking route. It also restarts the pods, which is needed because the leaked clients were never released, so each pod's pool still counts them as in use even after step 2.

Step 4. Verify recovery:

sql
SELECT state, count(*) FROM pg_stat_activity GROUP BY state;

Idle in transaction should be 0 and total connections back near 31. Check that p95 latency and the 5xx rate return to normal.

Step 5. Communicate. Post a status update in the incident channel and keep the job suspended until the fix is deployed.

3. Permanent fix

Code. A single SELECT does not need a transaction, so use pool.query(). It takes a connection and always returns it, and the connection is not held while the PDF renders.

js
router.get("/receipts/:id/pdf", requireAuth, async (req, res, next) => {
  try {
    const { rows } = await pool.query(
      "SELECT * FROM receipts WHERE id = $1 AND user_id = $2",
      [req.params.id, req.user.id]
    );
    if (!rows.length) return res.status(404).end();
    const pdf = await renderPdf(rows[0]);
    res.type("application/pdf").send(pdf);
  } catch (err) {
    next(err);
  }
});

Also in code:

Where a real transaction is needed, always use try/finally with ROLLBACK on error and client.release() in finally.
Fix the issued_at invalid date error in the PDF renderer.
Make receipt-reminder request only rides that have a receipt, so it stops producing 404s.

Configuration.

Set idle_in_transaction_session_timeout so Postgres kills stuck transactions automatically:
sql
ALTER ROLE app SET idle_in_transaction_session_timeout = '30s';
Leave headroom on connections. Today 5 x 20 = 100 = max_connections, with nothing left for psql, the job or surge pods during a deploy. Lower the pool max (for example to 15) or put PgBouncer in front.
Lower the pool connectionTimeoutMillis from 30 s to a few seconds so requests fail fast instead of piling up.
4. Alerts and checks that would have caught it
Idle in transaction: alert when any session is idle in transaction for more than 1 minute. This would have fired around 01:32, about 10 minutes before latency moved.
Database connections: alert at 80% of max_connections.
Connection pool: alert when requests are waiting for a connection (pool waiting count above 0) or the pool is fully used.
p95 latency and 5xx rate: these catch it at the same time users notice, so they are the backstop, not the early warning.
Before release: a test for the route's 404 and error paths that checks the pool is back to idle, and a staging run of receipt-reminder against the new version.
5. Reply to my teammate

I don't think this is a capacity problem. API CPU is at 9% and database CPU at 12%, so nothing is short of resources. pg_stat_activity shows 94 connections idle in transaction on the new receipts query. They are leaked and never closed. It is a blocked stream: a wider pipe does not clear the blockage.

Raising max_connections to 500 only gives the leak more connections to fill, and on Postgres that setting needs a database restart, which is an outage in the middle of an incident. Going to 10 pods makes it worse: 10 x 20 = 200 pool connections, all leaking the same way.

I am stopping the job, killing the stuck sessions and rolling back to v2.13.2. Can you watch p95 latency and the connection count while I do it, and tell me if they are not recovering?

6. Postmortem
Impact: from 01:42 until the rollback completed (about 02:15), rides-api was very slow and partly down. p95 latency went from 120 ms to 9.1 s and 14% of requests failed, including search and booking.
Cause: the PDF receipt route added in v2.14.0 opened a transaction and did not release the connection when the receipt was missing or the PDF render failed.
Trigger: the nightly receipt-reminder job called that route for 30 days of rides and leaked all 100 database connections within about 12 minutes.
Detection: a latency page at 02:00, 18 minutes after the problem started. No alert existed for idle in transaction sessions or connection usage.
Fix: suspended the job, terminated the stuck sessions and rolled back to v2.13.2.
Prevention: the route now uses pool.query() with error handling, and idle_in_transaction_session_timeout is set to 30 s.
Prevention: pool size is reduced to leave connection headroom, and alerts are added for idle in transaction sessions and connection usage above 80%.
Prevention: new endpoints get tests for their error paths, and nightly jobs run in staging against a release before it reaches production.
