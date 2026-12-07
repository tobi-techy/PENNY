# Guard's x402 pair: one Node image with two entry points.
#
# Node, not Bun. @concordium/web-sdk v12 is not importable under Bun, and this tree
# carries its own lockfile rather than joining the Bun workspace (see src/shared.mjs).
#
# Both processes share this image because they share the dependencies and the
# config: the seller is the default command and the facilitator overrides it with
# `command: ["node", "--dns-result-order=ipv4first", "src/facilitator.mjs"]`.
FROM node:24-slim AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force

FROM node:24-slim
WORKDIR /app
ENV NODE_ENV=production

COPY --from=deps /app/node_modules ./node_modules
COPY package.json ./
COPY src ./src

# src/shared.mjs resolves the repo root from its own path, and /app/src/../../.. is
# `/`. The registry config is not baked in: deploy/compose.yaml mounts the repo's
# `config/` at /config read-only, so payTo, token id and the badge roster stay the
# repository's files instead of a snapshot inside the image.
ENV PENNY_X402_PORT=4020 \
    PENNY_X402_FACILITATOR_PORT=4021

# No seed in this image, ever. The facilitator gets it mounted read-only at
# /run/secrets/concordium-seed.txt; the seller never reads one.
USER node
EXPOSE 4020 4021

CMD ["node", "--dns-result-order=ipv4first", "src/server.mjs"]
