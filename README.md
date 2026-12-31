# Millán Chiclana — Sitio Web Corporativo y Portal de Clientes

Sitio web oficial y **Portal Privado de Clientes** de **Millán Chiclana** (*Millán Servicios Montajes e Interiorismos S.L.*), especialistas en cerámica, baños, chimeneas y materiales de construcción en el **Polígono Industrial Pelagatos, Chiclana de la Frontera (Cádiz)**.

---

## 📁 Estructura del Proyecto

```text
├── index.html                  # Inicio: carrusel Hero, resumen de sedes, buscador global, marcas y escaparate del Portal
├── marcas.html                 # Directorio de 78 marcas oficiales (41 Exposición + 37 Almacén) con filtros y catálogos online
├── chimeneas.html              # Sección especializada en chimeneas, estufas de leña y pellets
├── sobre-nosotros.html         # Historia desde 1986, instalaciones de ambas sedes, servicios y FAQ
├── contacto.html               # Horarios, mapas interactivos y formulario de presupuesto
├── mapa-web.html               # Mapa web estructurado
├── portal-clientes.html        # Portal Privado de Clientes + Backoffice ERP (Admin y Empleados)
├── portal-manifest.json        # Manifiesto PWA (instalable como app en iOS y Android)
├── portal-sw.js                # Service Worker del Portal de Clientes
├── enviar-correo.php           # Backend de formulario web con bloqueo anti-duplicados y Reply-To directo
├── aviso-legal.html            # Aviso Legal (LSSI-CE)
├── politica-privacidad.html    # Política de Privacidad (RGPD / LOPDGDD)
├── politica-cookies.html       # Política de Cookies
├── .htaccess                   # URLs limpias (sin .html), cabeceras de seguridad HTTP y bloqueo de archivos internos
├── sitemap.xml / robots.txt    # Indexación para buscadores tradicionales y motores de IA
├── llms.txt                    # Resumen estructurado del negocio para asistentes de IA
├── api/
│   └── portal.php              # API REST del Portal de Clientes (PHP 8 + SQLite 3 + ZIP + SMTP + correos HTML)
├── data/                       # Datos privados en tiempo de ejecución (excluido de Git y bloqueado por data/.htaccess)
│   ├── .htaccess               # Bloquea cualquier acceso HTTP directo a la BD y a los PDFs
│   ├── portal_docs.sqlite      # Base de datos SQLite 3 (usuarios, documentos, notificaciones, consultas, ajustes, auditoría)
│   └── pdfs/                   # Archivos PDF almacenados en disco
├── scripts/
│   ├── dev-router.php          # Router local para php -S (emula URLs limpias y bloqueos de .htaccess)
│   ├── bump-cache-version.js   # Actualiza automáticamente la versión ?v= anti-caché en todos los HTML
│   └── git-commit.js           # Actualiza versión anti-caché y registra commit automáticamente
└── assets/
    ├── css/
    │   └── styles.css          # Estilos compilados (Tailwind CSS + diseño corporativo)
    ├── js/
    │   ├── data.js             # Base de datos web: 78 marcas, enlaces a catálogos, reseñas y FAQ
    │   ├── main.js             # Lógica web: horarios en vivo, festivos, modales QR, filtros y formulario
    │   ├── geo-data.js         # Catálogo geográfico: 200 países, 52 provincias y 8.125 municipios oficiales INE
    │   └── portal.js           # Lógica completa del Portal de Clientes, Backoffice ERP, OCR y modo oscuro
    └── img/                    # Fotografías reales de instalaciones, logotipos oficiales, favicons e icono PDF AVIF
```

---

## ⚡ Funcionalidades de la Web Corporativa

1. **Indicador de Horario en Vivo y Calendario de Festivos (`main.js`):**
   - Calcula en tiempo real (`Europe/Madrid`) si la **Sede Exposición (N23)** y la **Sede Almacén (N16)** están abiertas o cerradas, incluyendo festivos nacionales, autonómicos, locales de Chiclana y Semana Santa automática.
2. **Directorio de 78 Marcas Oficiales y Catálogos Externos (`data.js` / `marcas.html`):**
   - Buscador instantáneo, filtros por sede y categoría y enlace a catálogos oficiales.
3. **Formulario Anti-Duplicados y Respuesta Directa (`enviar-correo.php`):**
   - Destinatario: `millan@millanchiclana.com` | Remitente: `web@millanchiclana.com`, con `Reply-To` al cliente y bloqueo anti-duplicados.
4. **Modal "Llamar Ahora" para Ordenador y Móvil:**
   - En móvil lanza la llamada directa; en escritorio muestra los teléfonos de ambas sedes con código QR escaneable.
5. **SEO Local y Optimización para IA (`Schema.org` + `llms.txt`):**
   - Datos estructurados `HomeAndConstructionBusiness` y `llms.txt`.

---

## 🔐 Portal de Clientes y Backoffice ERP (`portal-clientes.html` + `api/portal.php`)

### Área de Cliente
- **Acceso seguro y alta automática:** el cliente se da de alta al emitirle su primer documento o manualmente; activa o recupera su contraseña mediante **código de verificación de 6 dígitos** por correo (con aceptación obligatoria RGPD).
- **Documentos agrupados por Mes y Año:** soporte para **Factura, Factura Proforma, Factura Rectificativa, Factura Simplificada, Presupuesto, Albarán, Pedido, Nota de Abono y Otros**, con visor PDF integrado, descarga directa y **exportación ZIP por año o trimestre** (con resumen `.csv` compatible con Excel).
- **Presupuestos y Consultas:** obliga a visualizar el PDF antes de aceptar o rechazar un presupuesto, con confirmación previa; envío de consultas sobre cualquier documento y seguimiento en *Mis Consultas y Respuestas*.
- **Notificaciones y Datos Bancarios:** campana con bocadillo animado al llegar avisos nuevos, datos de transferencia copiables en 1 clic en facturas pendientes, enlace directo opcional desde el email (`?doc=ID`), **Modo Claro / Oscuro**, **cierre de sesión automático** configurable (`al cerrar`, `1h`, `1d`, `1 semana`, `nunca`) y **Centro de Ayuda** interactivo con envío directo de correo de soporte.
- **App instalable (PWA):** compatible con instalación en pantalla de inicio en iOS y Android.

### Panel Backoffice (Administrador y Empleados)
- **Tabla ERP densa y rápida:** paginación (25/50/100), cambio rápido de estado inline y acciones masivas, fechas de vencimiento opcionales con recordatorio de pago y reenvío de cualquier documento por correo (al email registrado o a otra dirección puntual).
- **Lectura automática OCR + Subida Masiva (Lote):** al arrastrar facturas PDF de Millán (incluso escaneadas/imagen), `PDF.js` + `Tesseract.js` extraen nº de documento, fecha, CIF/DNI, cliente, importe y forma de pago en el navegador; subida en lote de hasta 50 PDFs.
- **Gestión de Clientes:** modal buscador instantáneo por CIF/DNI, nombre, código o email; validación única de CIF/DNI y correo con aviso en tiempo real de duplicados; domicilio estructurado (200 países y 8.125 municipios INE con Cádiz / Chiclana por defecto); **notas internas privadas** y **exportación a CSV**.
- **Papelera de 14 días (Admin):** los documentos eliminados se conservan 14 días con restauración en 1 clic antes del borrado definitivo.
- **Panel de Empleados y Estadísticas Internas:** alta/edición/suspensión de empleados, cambio de contraseña en modal dedicado y permiso individual para consultar **Estadísticas** (facturación mensual, cobros, comparativa por sede y Top 10 clientes).
- **Comunicación y Avisos:** gestión de consultas con filtros (*Todas / Sin responder / Respondidas*), edición de respuesta y borrado; banner global en portada del portal y **Envío Masivo de Avisos** (campana + email opcional).
- **Auditoría, Ajustes y Backup en 1 clic:** historial paginado con retención automática configurable (`7 / 14 / 30 / 90 días / no borrar nunca`) y purga manual; configuración de IBAN, SMTP y **correos corporativos HTML (`multipart/alternative`)** con vista previa; y botón **Descargar Backup (.ZIP)** (base de datos SQLite + todos los PDFs + guía de restauración).

---

## 🛡️ Seguridad Implementada

- **Base de datos SQLite 3** (`data/portal_docs.sqlite`) y PDFs (`data/pdfs/`) fuera de acceso web mediante `data/.htaccess` y `.htaccess` raíz (`403 Forbidden`).
- **Autenticación y sesiones:** contraseñas con `password_hash()` (bcrypt), cookies `HttpOnly` + `SameSite=Lax` + `Secure` en HTTPS, `session.use_strict_mode=1` y rotación de ID de sesión.
- **Protección CSRF:** token criptográfico por sesión verificado con `hash_equals()` en cabecera `X-CSRF-Token` en todos los `POST` autenticados.
- **Anti-fuerza bruta:** bloqueo temporal de 15 min tras 5 contraseñas incorrectas, invalidación del código OTP tras 5 intentos fallidos y cooldown de 60 s en producción.
- **Control de acceso (RBAC / IDOR):** validación de rol y propiedad en todos los endpoints, SQL preparado (`PDO::prepare`), validación real de archivos PDF (`is_uploaded_file`, cabecera `%PDF-` y MIME `finfo`), sanitización anti-CRLF en correos y cabeceras HTTP de seguridad (`X-Content-Type-Options`, `X-Frame-Options`, `Referrer-Policy`, `Permissions-Policy`).

---

## 💻 Desarrollo Local

Requisitos: **PHP 8.1+** (con extensiones `pdo_sqlite`, `zip`, `fileinfo` y `json`) y **Node.js** (para los scripts de caché/commit).

```bash
# Arrancar el servidor local con soporte de URLs limpias (/portal-clientes)
php -S 127.0.0.1:8000 -t . scripts/dev-router.php
```

Abrir en el navegador: `http://127.0.0.1:8000/portal-clientes`

*(En entorno local `127.0.0.1` / `localhost` se muestran credenciales de prueba y el código de activación de 6 dígitos en pantalla; en producción se ocultan automáticamente.)*

---

## 🚀 Despliegue en Hosting Compartido (Arsys)

1. Seleccionar **PHP 8.1 – 8.4** en el panel de Arsys (con `pdo_sqlite` y `zip` activos, incluidos de serie).
2. Subir los archivos del proyecto manteniendo `.htaccess` en la raíz y `data/.htaccess` dentro de `data/`.
3. Verificar permisos de escritura para PHP sobre `data/` y `data/pdfs/`, y `upload_max_filesize >= 16M`.
4. Configurar el correo real en **Ajustes → 3. Envío de Correos Electrónicos (SMTP)** usando los datos de Arsys (`smtp.servidoresdns.net`, puerto `587` STARTTLS o `465` SSL) e introducir el **IBAN oficial**.
5. Realizar copias de seguridad periódicas desde **Ajustes → Descargar Backup (.ZIP)**.

---

## 🌿 Ramas de Git

- **`main`**: versión estable de la web corporativa en producción.
- **`desarrollo`**: rama activa con el **Portal de Clientes**, Backoffice ERP y mejoras en pruebas antes de pasar a producción.

---

## 🛠️ Mantenimiento Rápido

- **Editar marcas, enlaces de catálogos, reseñas o preguntas frecuentes:** [`assets/js/data.js`](./assets/js/data.js).
- **Cambiar el correo receptor de los formularios web:** constante `RECIPIENT_EMAIL` en [`enviar-correo.php`](./enviar-correo.php).
- **Modificar horarios o festivos:** función `initLiveStoreHoursStatus` en [`assets/js/main.js`](./assets/js/main.js).
- **API y base de datos del Portal de Clientes:** [`api/portal.php`](./api/portal.php).
