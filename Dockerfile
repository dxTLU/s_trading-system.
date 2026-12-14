# APEX: the web app plus the optional backend (live quotes, news, economic series, SEC filings), in one image.
#
#   docker build -t apex .
#   docker run --rm -p 8787:8787 apex                                  # Yahoo (free, no key)
#   docker run --rm -p 8787:8787 -e FINNHUB_API_KEY=... apex           # Finnhub free tier
#   docker run --rm -p 8787:8787 -e APEX_PROVIDER=simulated apex       # offline, synthetic
#
# Optional: -e APEX_SEC_USER_AGENT="APEX research you@example.com" (company filings)
#           -e FRED_API_KEY=...  (economic release dates and revisions)
#
# Then open http://localhost:8787. Configuration: docs/backend.md.

# ---- build the static web app ----
FROM node:22-alpine AS build
WORKDIR /src
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY . .
RUN npm run build

# ---- runtime: Node runs the TypeScript server directly; it has no npm dependencies ----
FROM node:22-alpine
ENV NODE_ENV=production \
    PORT=8787 \
    HOST=0.0.0.0 \
    APEX_STATIC_DIR=/app/dist \
    NODE_NO_WARNINGS=1
WORKDIR /app
COPY --from=build /src/package.json ./
COPY --from=build /src/server ./server
COPY --from=build /src/src/live/protocol.ts ./src/live/protocol.ts
COPY --from=build /src/dist ./dist
USER node
EXPOSE 8787
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s \
  CMD wget -q -O /dev/null http://127.0.0.1:8787/api/health || exit 1
CMD ["node", "server/main.ts"]
