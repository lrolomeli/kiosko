FROM python:3.12-alpine

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    TZ=America/Mexico_City

# tzdata permite resolver America/Mexico_City con zoneinfo.
RUN apk add --no-cache tzdata \
    && adduser -D -H -u 10001 app

WORKDIR /app
COPY app.py /app/app.py

# En docker-compose el usuario se sobreescribe con HOST_UID:HOST_GID
# para que ./data siga siendo del usuario del host.
USER app
EXPOSE 8000

CMD ["python", "/app/app.py"]
