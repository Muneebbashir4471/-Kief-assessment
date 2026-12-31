I'm doing a DevOps take-home assessment (PDF attached). It has two tasks. I've already
gone through it and found the main problems myself, so I want you to fix the files based
on my findings below and keep everything simple enough that I can explain every line.

TASK 1 - rides-api build and deploy setup (Dockerfile, GitHub Actions workflow, k8s files)

Problems I found:

Downtime on deploy
- The deployment has no readiness probe, so new pods get traffic before the app is ready.
  The app needs about 20 seconds to connect to the database. Add a readiness probe on
  /ready and a liveness probe on /healthz, both on port 3000.
- The rolling update has maxUnavailable: 2 and maxSurge: 0, so 2 of the 3 pods are killed
  before new ones are up. Change it to maxUnavailable: 0 and maxSurge: 1.
- There is no graceful shutdown. CMD npm start does not pass SIGTERM to node, and server.js
  has no shutdown code. Use CMD ["node", "server.js"], add a SIGTERM handler to server.js
  that closes the server, and add a short preStop sleep in the deployment.

Leaked secrets
- The Dockerfile has the production DATABASE_URL with the password in an ENV line. Remove
  it and read it from a Kubernetes Secret at runtime.
- NPM_TOKEN is passed as a build arg and written into .npmrc, so it stays in the image
  history. Use a BuildKit secret mount instead.
- The workflow echoes the NPM token into the CI logs. Remove that line.
- JWT_SECRET is hardcoded in the deployment as "change-me-in-prod". Read it from a
  Kubernetes Secret with secretKeyRef.

Rollback and pipeline
- The image is only tagged latest, so there is nothing reliable to roll back to. Tag the
  image with the commit id, and have the pipeline put that tag into the deployment file
  before applying it.
- The workflow runs on pull requests too, which means PRs deploy to production. It should
  run only on push to main.
- The workflow does apply and then rollout restart, and never checks the result. Apply
  once and then run kubectl rollout status so a failed deploy fails the pipeline.

Smaller things to fix as well: pin the node base image instead of node:latest, use a
multi-stage build, use npm ci, run as a non-root user, add a .dockerignore, add resource
requests and limits, and log in to ghcr.io with GITHUB_TOKEN instead of a personal token.

Do not add extra tools like kustomize or helm. Plain kubectl and sed in the pipeline is
enough. If you find other problems I missed, fix them and tell me.

TASK 2 - the 2 AM slowdown

My analysis:
- The root cause is the new /receipts/:id/pdf route from v2.14.0. It takes a connection
  from the pool and runs BEGIN, but when the receipt is not found (404) or renderPdf
  throws, it returns without COMMIT and without client.release(). The connection stays
  idle in transaction forever.
- The nightly receipt-reminder job hit this route for every ride, so all 5 pods x 20
  connections = 100 were leaked, which is exactly max_connections. After that every other
  request timed out waiting for a connection.
- It is not a resource problem. CPU went down on both the API pods and the database.
- My plan for the first 15 minutes: stop the job, kill the idle in transaction
  connections, then roll back to revision 41 (v2.13.2).
- Permanent fix: use pool.query() with no transaction in that route, and set
  idle_in_transaction_session_timeout on the database.
- Alerts that would have caught it: p95 latency, and database connection / idle in
  transaction counts.
- My teammate wants to raise max_connections to 500 and scale to 10 pods. I disagree:
  it is a leak, not a capacity problem, so more connections would just fill up the same
  way and more pods would ask for even more connections.

Please write the fixed route, and write the six answers from the PDF using my analysis,
with the exact lines of evidence, the actual commands and SQL, and a 5 to 8 line
postmortem.

OUTPUT

Put Task 1 files in a folder called task1 and Task 2 files in a folder called task2.
Write one NOTES.md that covers both tasks: for each Task 1 problem say what is wrong,
the fix and why, in short. Also include what to do about the secrets that already leaked
and the exact rollback command. Keep the language simple and short.


kustomization.yaml 
there was no need for this file and also there is no  need for revisionHistoryLimit: 10




In NOTES.md, also answer:
• What you would do about the secrets that already leaked.
• The exact command or steps to roll back to the previous version.

the password that are already exposed need to be rotated 
i will use the image tag from commit id instead of a generic tag like latest 
this will help me roll back to the previous version 

kubectl rollout undo deployment/rides-api --namespace 
or i can use 
kubectl rollout undo deployment/rides-api --to-revision=3 -n <your-namespace>
to go to a specific revision 

now for task 2 

the exat rootcause was the connection sitting idle in transaction instead of being closed 
the first step i will take in next 15 minutes is to rollback 
the steps include 
stop the job then kill the idle in transaction connection and then rollback with a previous stable version 
i will fix the code is to use pool.query()
and in configration using idle_in_transaction_session_timeout using this to automatically kill the ideal ones after a certain amount of time 

the aleart that could have caught this before use noticed are p95 latency alert and connection pool alert 

i explain my teammate with that the 
its not a resource issue its a connection issue istead as cpu and ram utilization are explaning us that so increasing the pod and db connection wont fix it it just increase the size just like a stream we need to fix the blockage which pg_stat_activity is showing us its the ideal transcation issue which is not being closed and i will ask for its help to monitor the p95 latencey  and connection pool when i am fixing the solution 

create the short postmortem 

create me a notes.md for this
