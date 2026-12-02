# Live-Kartenscanner

Web-App zum Scannen von Pokémon-Karten mit offener Handykamera: Karte in den Rahmen halten, die App erkennt sie automatisch, speichern, nächste Karte. Ergänzung zum Claude-Artefakt „Mein Kartenordner“.

## So funktioniert die Erkennung

1. Die Kamera läuft dauerhaft. Liegt eine neue Karte ruhig im Rahmen, wird ein Bild aufgenommen und an den Kartenkanten zugeschnitten.
2. Texterkennung (Tesseract.js, läuft komplett auf dem Gerät) liest unten Sammlernummer, Gesamtzahl und Set-Kürzel und oben den Namen. Das wird mit der Kartendatenbank abgeglichen.
3. Ist das nicht eindeutig, fragt die App optional Claude (`claude-opus-5-5`, niedrige Effort-Stufe) – mit einem eigenen API-Schlüssel, der nur im Browser gespeichert wird.
4. Gespeicherte Karten landen in einer Liste im Browser. Von dort als JSON exportieren und im Kartenordner unter „Scannen → Aus dem Live-Scanner importieren“ einlesen.

## Aufbau

- `src/` – Quelltext (`main.js`, `claude.js`, `index.html`)
- `docs/` – gebaute Seite für GitHub Pages, inklusive Tesseract-Dateien und Kartendaten (`docs/data/db.json`, `docs/data/prices.json`)
- `build.mjs` – baut `src/` nach `docs/`

```bash
npm install
npm run build
```

Kartendaten: [pokemon-tcg-data](https://github.com/PokemonTCG/pokemon-tcg-data), deutsche Pokémon-Namen aus [PokeAPI](https://github.com/PokeAPI/pokeapi), Preise (Cardmarket) über die Pokémon TCG API.
