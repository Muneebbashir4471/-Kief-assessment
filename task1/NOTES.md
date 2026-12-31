# NOTES.md

## Task 1: Additional questions

### What I would do about the secrets that already leaked

Removing the secrets from the files is not enough. They are already in old image layers, CI logs and git history, so I treat every one of them as compromised and rotate it.

1. **Rotate first, clean up second.**
   - **Database password** (`Sup3rS3cret` in the Dockerfile `ENV DATABASE_URL`): change the password for the `app` user on prod-db, store the new one in a Kubernetes Secret, and restart the pods.
   - **NPM token** (passed as a build arg and echoed in the CI log): revoke it in the npm registry and issue a new read-only token.
   - **JWT secret** (`change-me-in-prod`, hardcoded in `deployment.yaml`): generate a new random value and store it in a Kubernetes Secret. This logs existing users out, which is acceptable because anyone with the old value could forge tokens.
   - **GHCR token and kubeconfig**: rotate these too, because they were used in the same workflow that was printing secrets and that ran on pull requests.
2. **Remove the exposed copies.** Delete the old `rides-api` images from ghcr.io (the password and token are readable with `docker history` and `docker inspect`) and delete the old workflow run logs.
3. **Check for misuse.** Review database connection logs and npm token usage for access from unknown IPs since the first leaked build.
4. **Stop it from happening again.** Secrets come from Kubernetes Secrets at runtime and a BuildKit secret mount at build time, never from `ENV`, `ARG` or `echo`. Add secret scanning (for example gitleaks) to CI.

I would not rely on rewriting git history. The values have been public to anyone with repo or image access, so rotation is the real fix.

### How to roll back to the previous version

Every image is tagged with the git commit SHA instead of `latest`. Each deploy therefore creates a Deployment revision that points to one exact image, which is what makes rollback possible. With `latest`, the previous revision points to the same tag, so an undo would not bring back the old code.

Roll back to the previous version (one command):

```bash
kubectl rollout undo deployment/rides-api -n <namespace>
```

Roll back to a specific revision:

```bash
kubectl rollout history deployment/rides-api -n <namespace>
kubectl rollout undo deployment/rides-api --to-revision=<number> -n <namespace>
```

Confirm the rollback finished:

```bash
kubectl rollout status deployment/rides-api -n <namespace>
```

Because the rolling update is now zero-downtime (readiness probe on `/ready`, `maxUnavailable: 0`), the rollback is also zero-downtime.
