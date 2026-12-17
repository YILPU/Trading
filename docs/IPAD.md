# Usar Outliners Charts en el iPad

El iPad no puede ejecutar Node.js, así que la app no se «instala» en él: se abre en **Safari**
desde un servidor. Hay dos formas.

| | A · GitHub Pages (recomendada) | B · Desde tu PC por Wi-Fi |
|---|---|---|
| PC encendido | No hace falta | Sí, con `INICIAR-IPAD.bat` abierto |
| Funciona fuera de casa | Sí | Solo en la misma red Wi-Fi |
| Gráficos, Pine, alertas, Binance / Coinbase / Hyperliquid | ✅ | ✅ |
| Datos macro (`ECONOMICS:` M2, `FX:`) | ❌ (necesitan el servidor local) | ✅ |

## A · GitHub Pages

1. En GitHub, en este repositorio: **Settings → Pages → Build and deployment → Source:
   «GitHub Actions»**.
2. Haz un push a `main` (o ve a **Actions → Publicar en GitHub Pages → Run workflow**).
3. Cuando termine (2–3 min), la dirección queda en **Settings → Pages**:
   `https://<usuario>.github.io/<repositorio>/`.
4. En el iPad abre esa dirección en Safari → botón **Compartir** → **Agregar a inicio**. Se abre a
   pantalla completa con el ícono de Outliners.

Si el repositorio es público, la página también lo es: cualquiera con la dirección puede abrirla.
Tus indicadores, listas y ajustes **no** se suben: quedan guardados solo en el Safari de tu iPad.

## B · Desde tu PC por Wi-Fi

1. En el PC, doble clic en **`INICIAR-IPAD.bat`** (la primera vez instala dependencias).
2. La ventana muestra una dirección como `http://192.168.1.20:5173`.
3. En el iPad (misma red Wi-Fi) escríbela en Safari. Si no carga, permite Node.js en el Firewall
   de Windows para **redes privadas**.
4. Opcional: **Compartir → Agregar a inicio**.

## Ten en cuenta

- Los datos guardados en el PC (`localhost`) y en el iPad son independientes. Para pasar tus
  scripts, usa la copia de seguridad de la app (exportar en el PC, importar en el iPad).
- El editor de Pine en iPad funciona mejor con teclado físico.
- Safari puede descargar la pestaña cuando pasa a segundo plano: las alertas solo suenan con la
  app abierta en pantalla.
