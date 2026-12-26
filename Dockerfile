FROM node:22-alpine
WORKDIR /app
ENV NODE_ENV=production
COPY package.json core.js server.js worker.js ./
EXPOSE 7000
CMD ["node", "server.js"]
