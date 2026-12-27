FROM node:24-slim AS frontend-build
WORKDIR /app/frontend
COPY frontend/package*.json ./
RUN npm ci
COPY frontend/ ./
RUN npm run build

FROM node:24-slim
WORKDIR /app
ENV NODE_ENV=production
ENV PORT=4000
COPY backend/package*.json ./backend/
RUN npm --prefix backend ci --omit=dev
COPY backend/ ./backend/
COPY --from=frontend-build /app/frontend/dist ./frontend/dist
RUN mkdir -p /data/uploads/logos /data/uploads/avatars
ENV TAWASA_DB=/data/tawasa.db
ENV TAWASA_UPLOADS=/data/uploads/logos
ENV TAWASA_AVATARS=/data/uploads/avatars
EXPOSE 4000
CMD ["node", "backend/src/server.js"]
