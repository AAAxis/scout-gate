# The one image every customer app runs in. App code is mounted read-only at /app; there is no npm install per app.
FROM node:26-alpine
WORKDIR /runtime
COPY package.json ./
RUN npm install --omit=dev --no-audit --no-fund && rm -rf /root/.npm
COPY *.mjs ./
USER 10001:10001
EXPOSE 3000
CMD ["node", "--max-old-space-size=640", "server.mjs"]
