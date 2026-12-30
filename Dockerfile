# Open-OverLeaf with TeX Live included.
# Build:  docker build -t open-overleaf .
# Run:    docker run -p 3210:3210 -v ool-data:/data open-overleaf

FROM node:22-trixie-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY . .
RUN npm run build && npm prune --omit=dev

FROM node:22-trixie-slim
# Ghostscript converts EPS pictures, and minted colors code with Python and Pygments.
# A broad TeX Live selection (the image is about 3 GB). For every package ever made, use
# --build-arg TEXLIVE="texlive-full" (about 6 GB).
ARG TEXLIVE="texlive-latex-base texlive-latex-recommended texlive-latex-extra texlive-fonts-recommended texlive-fonts-extra texlive-science texlive-pictures texlive-publishers texlive-bibtex-extra texlive-xetex texlive-luatex texlive-lang-european texlive-plain-generic biber latexmk latexdiff pandoc poppler-utils lmodern cm-super"
RUN apt-get update \
 && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends git ca-certificates openssh-client tini \
    ghostscript python3 python3-pygments ${TEXLIVE} \
 && rm -rf /var/lib/apt/lists/* \
 && useradd --create-home --uid 10001 ool \
 && mkdir /data && chown ool:ool /data

WORKDIR /app
COPY --from=build /app/package.json ./
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY --from=build /app/templates ./templates
COPY --from=build /app/bin ./bin

ENV NODE_ENV=production \
    OPEN_OVERLEAF_HOST=0.0.0.0 \
    OPEN_OVERLEAF_PORT=3210 \
    OPEN_OVERLEAF_DATA_DIR=/data

USER ool
VOLUME /data
EXPOSE 3210
HEALTHCHECK --interval=30s --timeout=5s CMD node -e "fetch('http://127.0.0.1:3210/api/status').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
ENTRYPOINT ["/usr/bin/tini", "--"]
CMD ["node", "--disable-warning=ExperimentalWarning", "dist/server/index.js"]
