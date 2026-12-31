# syntax=docker/dockerfile:1

# ---- build stage: has dev dependencies and the npm token, never shipped ----
FROM node:24-slim AS build
WORKDIR /app

# Manifests first so the dependency layer is cached until they change.
# .npmrc only contains the placeholder ${NPM_TOKEN}, not the token itself.
COPY package.json package-lock.json .npmrc ./

# The token is mounted for this one command only. It is not stored in a
# layer and does not show up in `docker history`.
RUN --mount=type=secret,id=npm_token \
    NPM_TOKEN="$(cat /run/secrets/npm_token)" npm ci

COPY . .
RUN npm run build

# Drop dev dependencies before the files are copied to the runtime stage.
RUN npm prune --omit=dev

# ---- runtime stage: what actually runs in the cluster ----
FROM node:24-slim
ENV NODE_ENV=production
WORKDIR /app

COPY --from=build --chown=node:node /app ./

# Non-root user that ships with the official image (uid 1000).
USER node
EXPOSE 3000

# Exec form: node is PID 1 and receives SIGTERM directly.
# DATABASE_URL and JWT_SECRET are injected at runtime by Kubernetes.
CMD ["node", "server.js"]
