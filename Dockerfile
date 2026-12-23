FROM node:22.24.0-alpine

WORKDIR /app

# Python + Pillow para generate_quiz_image.py; tzdata para zonas horarias.
RUN apk add --no-cache python3 py3-pillow tzdata

COPY package*.json ./
RUN npm ci --omit=dev && npm cache clean --force

COPY . .
RUN chmod +x /app/start.sh && chown -R node:node /app

USER node
EXPOSE 3939

CMD ["/app/start.sh"]
