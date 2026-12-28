FROM node:22-alpine
WORKDIR /app
COPY package.json package-lock.json ./
# Genau die Versionen aus package-lock.json, mit Prüfsummen
RUN npm ci --omit=dev && npm cache clean --force
COPY src ./src
COPY public ./public
ENV NODE_ENV=production
EXPOSE 8080
CMD ["node", "src/server.js"]
