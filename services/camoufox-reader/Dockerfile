# Camoufox reader: renders JavaScript pages and runs browser-only search routes (Google, DuckDuckGo)
# behind an address policy that blocks private, link-local and metadata addresses on every request,
# including redirect hops and sub-resources.
FROM python:3.12-slim
RUN apt-get update && apt-get install -y --no-install-recommends libgtk-3-0 libx11-xcb1 libasound2 libdbus-glib-1-2 libxt6 xvfb fonts-liberation ca-certificates && rm -rf /var/lib/apt/lists/*
RUN pip install --no-cache-dir "camoufox[geoip]==0.4.11" aiohttp==3.11.18 playwright==1.52.0 && useradd -m -u 1000 cf && chown -R cf /usr/local/lib/python3.12/site-packages/camoufox
USER cf
RUN python -m camoufox fetch
COPY --chown=cf server.py /home/cf/server.py
WORKDIR /home/cf
EXPOSE 8790
CMD ["python", "server.py"]
