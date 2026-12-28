# Outillage JS du monorepo (pnpm, vitest, tsup) : rien ne s'installe sur la machine hôte.
FROM node:24.24.0-slim
RUN npm install -g pnpm@12.30.1 && pnpm --version
WORKDIR /r
