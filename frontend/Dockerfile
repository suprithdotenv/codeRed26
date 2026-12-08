# TRACE web UI. docker build -t trace-frontend frontend/
FROM node:22-slim AS build
WORKDIR /web
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
RUN npm run build

FROM node:22-slim
WORKDIR /web
ENV NODE_ENV=production
COPY --from=build /web ./
USER node
EXPOSE 3000
# BACKEND_URL (where /api/v1 is proxied) and TRACE_API_TOKEN are read at runtime, never baked into the image.
CMD ["npm", "run", "start", "--", "--hostname", "0.0.0.0", "--port", "3000"]
