# Control por Gestos (Web) 🎥✋

Aplicación web que reconoce **órdenes mediante gestos de mano** usando la cámara de la computadora.  
Incluye un modo de **suspensión automática por inactividad** y un modo de **despertar** cuando detecta movimiento o presencia de la mano.

---

## ✨ Características

- ✅ Reconocimiento de mano en tiempo real con **MediaPipe Tasks Vision (HandLandmarker)** (WASM en navegador).
- ✅ Interfaz moderna con **Bootstrap**, Navbar y Footer.
- ✅ Modo **LISTENING / SUSPENDED**:
  - Si pasan algunos segundos sin una orden válida → entra en **SUSPENDED**.
  - Si detecta **movimiento** o **mano** → despierta y vuelve a reconocer.
- ✅ Manejo de errores: cuando no hay gesto coherente → **“Orden no reconocida”**.
- ✅ Estructura del proyecto separada en **HTML + CSS + JS**.
- ✅ Uso de `async/await` + `fetch()` para descargar el modelo `.task`.

---

## 🧩 Gestos soportados

> Los gestos pueden ajustarse según calibración y ergonomía.

| Acción | Gesto sugerido |
|------|-----------------|
| Avanzar | 👍 Pulgar arriba |
| Retroceder | 👎 Pulgar abajo |
| Detener | ✋ Palma abierta |
| Vuelta derecha | 🤙 Shaka (pulgar + meñique) |
| Vuelta izquierda | ✌️ Paz (índice + medio) |
| 90° derecha | Swipe ➡️ con índice |
| 90° izquierda | Swipe ⬅️ con índice |
| 360° derecha | ✊ Puño + movimiento circular horario |
| 360° izquierda | ✊ Puño + movimiento circular antihorario |

---

## 🗂️ Estructura del proyecto
