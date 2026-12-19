FROM node:22-alpine

WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --omit=dev

COPY src ./src
COPY public ./public
COPY LICENSE README.md ./

ENV NODE_ENV=production
ENV PORT=7000

EXPOSE 7000

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 7000) + '/health', { signal: AbortSignal.timeout(4000) }).then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

# Node como PID 1 para recibir SIGTERM directamente. Sin Chromium:
# este addon solo entrega URLs directas HLS/MP4/MKV/DASH/WebM.
CMD ["node", "src/server.js"]
