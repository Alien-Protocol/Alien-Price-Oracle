FROM node:22-bookworm-slim
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts && npm cache clean --force
COPY --chown=node:node scripts ./scripts
USER node
ENV NODE_ENV=production
EXPOSE 3000
CMD ["node", "scripts/server.ts"]
