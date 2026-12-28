# Chaîne de compilation WASM : emscripten épinglé + meson/ninja (requis par dav2d).
FROM emscripten/emsdk:7.0.5
RUN pip3 install --no-cache-dir --break-system-packages meson==1.6.1 ninja==1.13.2
WORKDIR /src
