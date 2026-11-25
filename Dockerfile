FROM node:24-alpine

WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && install -d -o node -g node /app/data

COPY --chown=node:node src/ src/
COPY --chown=node:node public/ public/
COPY --chown=node:node LICENSE ./

ENV NODE_ENV=production
USER node

EXPOSE 8787
CMD ["node", "src/server.mjs"]
