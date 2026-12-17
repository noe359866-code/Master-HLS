FROM node:22-alpine

RUN apk add --no-cache chromium nss freetype harfbuzz ca-certificates ttf-freefont

WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --omit=dev

COPY src ./src
COPY public ./public
COPY LICENSE README.md ./

ENV NODE_ENV=production
ENV PORT=7000
ENV MOVY_CHROMIUM_EXECUTABLE=/usr/bin/chromium-browser

EXPOSE 7000

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 7000) + '/health', { signal: AbortSignal.timeout(4000) }).then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

# Node must be PID 1 so a container runtime can deliver SIGTERM directly.
CMD ["node", "src/server.js"]
