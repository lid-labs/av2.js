# JS tooling of the monorepo (pnpm, vitest, tsup): nothing is installed on the host machine.
FROM node:24.24.0-slim
RUN npm install -g pnpm@12.30.1 && pnpm --version
WORKDIR /r
