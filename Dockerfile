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

CMD ["npm", "start"]
