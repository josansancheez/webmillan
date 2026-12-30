<?php
declare(strict_types=1);

/**
 * Portal de Clientes — API de Facturas, Presupuestos y Albaranes en PDF
 * Millán Chiclana (Millán Servicios Montajes e Interiorismos S.L.)
 *
 * Funcionalidades:
 * - Panel Admin CRUD de documentos PDF (Facturas, Presupuestos, Albaranes) y clientes.
 * - Creación automática del cliente al subirle su primer documento.
 * - Activación / recuperación de contraseña mediante código enviado por correo electrónico.
 * - Visor PDF seguro (inline) y descarga autenticada (ningún cliente puede ver PDFs ajenos).
 * - Organización y filtrado por Año, Mes, Tipo, Sede y Estado.
 * - Campana de notificaciones internas + aviso por correo electrónico opcional (preferencia del usuario).
 * - Acciones del cliente: aceptar presupuestos y enviar consultas sobre cualquier documento.
 */

ini_set('display_errors', '0');
ini_set('session.use_strict_mode', '1');
ini_set('session.use_only_cookies', '1');

$isHttps = (!empty($_SERVER['HTTPS']) && $_SERVER['HTTPS'] !== 'off')
    || (isset($_SERVER['SERVER_PORT']) && (int) $_SERVER['SERVER_PORT'] === 443)
    || (strtolower((string) ($_SERVER['HTTP_X_FORWARDED_PROTO'] ?? '')) === 'https');

session_name('MILLAN_PORTAL_SID');
session_set_cookie_params([
    'lifetime' => 60 * 60 * 24 * 7,
    'path'     => '/',
    'secure'   => $isHttps,
    'httponly' => true,
    'samesite' => 'Lax',
]);

if (session_status() !== PHP_SESSION_ACTIVE) {
    session_start();
}

const PORTAL_FROM_EMAIL   = 'web@millanchiclana.com';
const PORTAL_ADMIN_EMAIL  = 'millan@millanchiclana.com';
const PORTAL_BANK_HOLDER  = 'Millán Servicios Montajes e Interiorismos S.L.';
const PORTAL_BANK_IBAN    = 'ES00 0000 0000 0000 0000 0000'; // Sustituir por el IBAN oficial de Millán Chiclana
const MAX_LOGIN_ATTEMPTS  = 5;
const LOCKOUT_SECONDS     = 900; // 15 minutos

const DOC_TYPES = [
    'Factura',
    'Factura Proforma',
    'Factura Rectificativa',
    'Factura Simplificada',
    'Presupuesto',
    'Albarán',
    'Pedido',
    'Nota de Abono',
    'Otro documento',
];
const INVOICE_DOC_TYPES = ['Factura', 'Factura Proforma', 'Factura Rectificativa', 'Factura Simplificada'];
const PAYABLE_INVOICE_TYPES = ['Factura', 'Factura Proforma', 'Factura Simplificada'];
const DOC_SEDES = ['Sede Exposición (N23)', 'Sede Almacén (N16)', 'Ambas Sedes'];
const DOC_STATUSES = ['Pendiente', 'Pagada', 'Aceptado', 'Rechazado', 'Entregado', 'En revisión'];
const CLIENT_TYPES = ['Profesional', 'Particular'];
const SESSION_TIMEOUTS = ['on_close', '1h', '1d', '1w', 'never'];

function sessionTtlSeconds(string $policy): ?int
{
    return match ($policy) {
        'on_close' => 0,
        '1h'       => 3600,
        '1d'       => 86400,
        '1w'       => 604800,
        'never'    => 60 * 60 * 24 * 365 * 5,
        default    => 604800,
    };
}

function applySessionCookiePolicy(string $policy): void
{
    global $isHttps;
    if (!in_array($policy, SESSION_TIMEOUTS, true)) {
        $policy = '1w';
    }
    $ttl = sessionTtlSeconds($policy);
    $_SESSION['portal_session_policy'] = $policy;

    if (in_array($policy, ['1h', '1d', '1w'], true)) {
        $_SESSION['portal_expires_at'] = time() + (int) $ttl;
    } else {
        $_SESSION['portal_expires_at'] = 0;
    }

    $expires = ($policy === 'on_close') ? 0 : (time() + (int) $ttl);
    setcookie(session_name(), session_id(), [
        'expires'  => $expires,
        'path'     => '/',
        'secure'   => $isHttps,
        'httponly' => true,
        'samesite' => 'Lax',
    ]);
}

function isLocalhostEnv(): bool
{
    $remote = (string) ($_SERVER['REMOTE_ADDR'] ?? '');
    if (!in_array($remote, ['127.0.0.1', '::1'], true)) {
        return false;
    }
    $host = (string) ($_SERVER['SERVER_NAME'] ?? $_SERVER['HTTP_HOST'] ?? '');
    return str_contains($host, '127.0.0.1') || str_contains($host, 'localhost');
}

function getCsrfToken(): string
{
    if (empty($_SESSION['portal_csrf_token']) || !is_string($_SESSION['portal_csrf_token'])) {
        $_SESSION['portal_csrf_token'] = bin2hex(random_bytes(32));
    }
    return $_SESSION['portal_csrf_token'];
}

function verifyCsrfIfAuthenticated(string $method, string $action): void
{
    if ($method !== 'POST') {
        return;
    }
    if (in_array($action, ['login', 'request_password', 'set_password'], true)) {
        return;
    }
    if (empty($_SESSION['portal_user_id'])) {
        return;
    }
    $expected = (string) ($_SESSION['portal_csrf_token'] ?? '');
    $provided = (string) ($_SERVER['HTTP_X_CSRF_TOKEN'] ?? $_POST['_csrf'] ?? '');
    if ($expected === '' || $provided === '' || !hash_equals($expected, $provided)) {
        respond(['ok' => false, 'error' => 'Token de seguridad (CSRF) inválido o caducado. Recarga la página e inténtalo de nuevo.'], 403);
    }
}

function respond(array $payload, int $status = 200): never
{
    header('Content-Type: application/json; charset=utf-8');
    header('Cache-Control: no-store, no-cache, must-revalidate, max-age=0');
    header('Pragma: no-cache');
    header('X-Content-Type-Options: nosniff');
    header('X-Frame-Options: SAMEORIGIN');
    header('Referrer-Policy: strict-origin-when-cross-origin');
    http_response_code($status);
    echo json_encode($payload, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
    exit;
}

function getJsonBody(): array
{
    $raw = file_get_contents('php://input');
    if ($raw === false || trim($raw) === '') {
        return $_POST ?: [];
    }
    $decoded = json_decode($raw, true);
    if (!is_array($decoded)) {
        return $_POST ?: [];
    }
    return $decoded;
}

function cleanText(mixed $value, int $maxLen = 255): string
{
    $str = trim((string) ($value ?? ''));
    if (function_exists('mb_substr')) {
        return mb_substr($str, 0, $maxLen, 'UTF-8');
    }
    return substr($str, 0, $maxLen);
}

function normalizeCifDni(mixed $value): string
{
    $raw = strtoupper(trim((string) ($value ?? '')));
    return preg_replace('/[\s.-]+/', '', $raw) ?? '';
}

function isValidSpanishCifDni(string $id): bool
{
    // DNI (8 dígitos + letra), NIE (X/Y/Z + 7 dígitos + letra) o CIF (letra + 7 dígitos + control)
    return (bool) preg_match('/^([0-9]{8}[A-Z]|[XYZ][0-9]{7}[A-Z]|[ABCDEFGHJNPQRSUVW][0-9]{7}[0-9A-J])$/', $id);
}

function parseAddressFields(array $src, string $prefix = ''): array
{
    $street   = cleanText($src[$prefix . 'street'] ?? '', 160);
    $postal   = cleanText($src[$prefix . 'postal_code'] ?? '', 15);
    $city     = cleanText($src[$prefix . 'city'] ?? '', 80);
    $province = cleanText($src[$prefix . 'province'] ?? '', 80);
    $country  = cleanText($src[$prefix . 'country'] ?? 'España', 80);

    if (mb_strlen($street) < 3) {
        respond(['ok' => false, 'error' => 'La dirección (calle y número) es obligatoria.'], 422);
    }
    if (mb_strlen($postal) < 4) {
        respond(['ok' => false, 'error' => 'El código postal es obligatorio.'], 422);
    }
    if (mb_strlen($city) < 2) {
        respond(['ok' => false, 'error' => 'La población es obligatoria.'], 422);
    }
    if (mb_strlen($province) < 2) {
        respond(['ok' => false, 'error' => 'La provincia es obligatoria.'], 422);
    }
    if (mb_strlen($country) < 2) {
        respond(['ok' => false, 'error' => 'El país es obligatorio.'], 422);
    }

    $full = "{$street}, {$postal} {$city} ({$province}), {$country}";
    return [
        'street'      => $street,
        'postal_code' => $postal,
        'city'        => $city,
        'province'    => $province,
        'country'     => $country,
        'address'     => $full,
    ];
}

function pdfStorageDir(): string
{
    $dir = dirname(__DIR__) . '/data/pdfs';
    if (!is_dir($dir)) {
        @mkdir($dir, 0775, true);
    }
    return $dir;
}

/**
 * Genera un archivo PDF 1.4 válido y ligero para documentos de ejemplo o sin archivo adjunto.
 */
function generateSamplePdf(string $filePath, array $info): void
{
    $esc = static function (string $s): string {
        $ascii = iconv('UTF-8', 'Windows-1252//TRANSLIT//IGNORE', $s);
        if ($ascii === false) {
            $ascii = $s;
        }
        return str_replace(['\\', '(', ')'], ['\\\\', '\\(', '\\)'], $ascii);
    };

    $lines = [
        'MILLAN CHICLANA — Millan Servicios Montajes e Interiorismos S.L.',
        'Pol. Ind. Pelagatos · Av. Bahia de Algeciras N23 (Exposicion) / N16 (Almacen)',
        '11130 Chiclana de la Frontera (Cadiz) · Tel: 956 53 61 04 · CIF: B72232101',
        '--------------------------------------------------------------------------------',
        strtoupper($info['doc_type']) . ' N.o: ' . $info['doc_number'],
        'Fecha de emision: ' . $info['doc_date'] . '   |   Estado: ' . $info['status'],
        'Sede: ' . $info['sede'],
        'Cliente: ' . $info['client_name'] . (!empty($info['client_cif']) ? ' · CIF/DNI: ' . $info['client_cif'] : ''),
        'Domicilio: ' . (!empty($info['client_address']) ? $info['client_address'] : 'Chiclana de la Frontera'),
        '--------------------------------------------------------------------------------',
        'Concepto: ' . $info['title'],
        'Importe Total (IVA incluido): ' . number_format((float) $info['amount'], 2, ',', '.') . ' EUR',
        '--------------------------------------------------------------------------------',
        'Detalle / Observaciones:',
        $info['notes'] ?: 'Documento disponible en el Portal de Clientes de Millan Chiclana.',
        '',
        'Gracias por confiar en Millan Chiclana.',
    ];

    $stream = "BT\n/F1 13 Tf\n50 770 Td\n(" . $esc($lines[0]) . ") Tj\n/F1 9 Tf\n0 -18 Td\n";
    for ($i = 1; $i < count($lines); $i++) {
        $fontSize = ($i === 4 || $i === 10) ? 11 : 9.5;
        $stream .= "/F1 {$fontSize} Tf\n(" . $esc($lines[$i]) . ") Tj\n0 -18 Td\n";
    }
    $stream .= "ET\n";

    $objects = [];
    $objects[1] = "1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n";
    $objects[2] = "2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n";
    $objects[3] = "3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>\nendobj\n";
    $objects[4] = "4 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>\nendobj\n";
    $objects[5] = "5 0 obj\n<< /Length " . strlen($stream) . " >>\nstream\n" . $stream . "endstream\nendobj\n";

    $pdf = "%PDF-1.4\n";
    $offsets = [0];
    foreach ($objects as $num => $obj) {
        $offsets[$num] = strlen($pdf);
        $pdf .= $obj;
    }
    $xrefPos = strlen($pdf);
    $pdf .= "xref\n0 " . (count($objects) + 1) . "\n";
    $pdf .= "0000000000 65535 f \n";
    for ($i = 1; $i <= count($objects); $i++) {
        $pdf .= sprintf("%010d 00000 n \n", $offsets[$i]);
    }
    $pdf .= "trailer\n<< /Size " . (count($objects) + 1) . " /Root 1 0 R >>\nstartxref\n{$xrefPos}\n%%EOF\n";

    file_put_contents($filePath, $pdf);
}

/**
 * Construye el HTML corporativo de Millán Chiclana a partir del texto plano del correo.
 * Destaca automáticamente códigos de 6 dígitos, listas de detalles y botones al portal.
 */
function buildCorporateEmailHtml(string $subject, string $bodyText): string
{
    $esc = static fn(string $s): string => htmlspecialchars($s, ENT_QUOTES | ENT_SUBSTITUTE, 'UTF-8');
    $lines = preg_split("/\r\n|\n|\r/", trim($bodyText)) ?: [];

    $blocksHtml = '';
    $listItems = [];
    $flushList = static function () use (&$listItems, &$blocksHtml): void {
        if (!$listItems) {
            return;
        }
        $rows = '';
        foreach ($listItems as [$k, $v]) {
            $rows .= '<tr>'
                . '<td style="padding:7px 0;font-size:13px;color:#71717A;font-weight:700;width:36%;vertical-align:top;">' . $k . '</td>'
                . '<td style="padding:7px 0;font-size:13px;color:#111111;font-weight:700;vertical-align:top;">' . $v . '</td>'
                . '</tr>';
        }
        $blocksHtml .= '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:16px 0;background:#F9FAFB;border:1px solid #E5E7EB;border-radius:14px;padding:14px 18px;">'
            . $rows . '</table>';
        $listItems = [];
    };

    $ctaUrl = '';
    foreach ($lines as $rawLine) {
        $line = trim($rawLine);
        if ($line === '') {
            $flushList();
            continue;
        }
        // Detectar firma final estándar (se sustituye por pie corporativo)
        if (preg_match('/^(Un saludo,|Millán Chiclana\s*·)/i', $line)) {
            $flushList();
            continue;
        }
        // Detectar código de verificación de 6 dígitos
        if (preg_match('/c[oó]digo de verificaci[oó]n es:\s*(\d{6})/i', $line, $m)) {
            $flushList();
            $spaced = implode(' ', str_split($m[1]));
            $blocksHtml .= '<div style="margin:22px 0;padding:20px;background:#F4F4F5;border:2px dashed #111111;border-radius:16px;text-align:center;">'
                . '<div style="font-size:11px;font-weight:800;letter-spacing:1.2px;text-transform:uppercase;color:#52525B;margin-bottom:8px;">Código de verificación</div>'
                . '<div style="font-family:\'Courier New\',Courier,monospace;font-size:34px;font-weight:800;letter-spacing:6px;color:#111111;">' . $esc($spaced) . '</div>'
                . '<div style="font-size:12px;color:#71717A;margin-top:8px;">Válido durante 30 minutos · Uso único</div>'
                . '</div>';
            continue;
        }
        if (preg_match('/^\(Válido durante 30 minutos\)$/i', $line)) {
            continue;
        }
        // Detectar elementos de resumen (- Clave: Valor)
        if (preg_match('/^-\s*([^:]+):\s*(.+)$/', $line, $m)) {
            $listItems[] = [$esc(trim($m[1])), $esc(trim($m[2]))];
            continue;
        }
        $flushList();
        // Detectar enlace al portal para convertirlo en botón CTA
        if (preg_match('#(https://millanchiclana\.com/portal-clientes[^\s]*)#i', $line, $m)) {
            $ctaUrl = $m[1];
            $cleanIntro = trim(str_replace($ctaUrl, '', $line));
            $cleanIntro = rtrim($cleanIntro, ': ');
            if ($cleanIntro !== '') {
                $blocksHtml .= '<p style="margin:0 0 12px 0;font-size:14px;line-height:1.6;color:#3F3F46;">' . $esc($cleanIntro) . '</p>';
            }
            $blocksHtml .= '<div style="margin:20px 0 8px 0;text-align:center;">'
                . '<a href="' . $esc($ctaUrl) . '" target="_blank" style="display:inline-block;padding:13px 28px;background:#111111;color:#FFFFFF;text-decoration:none;font-size:14px;font-weight:800;border-radius:12px;">Acceder al Portal de Clientes &rarr;</a>'
                . '</div>';
            continue;
        }
        // Saludo inicial más destacado
        if (str_starts_with($line, 'Hola ')) {
            $blocksHtml .= '<p style="margin:0 0 14px 0;font-size:16px;font-weight:800;color:#111111;">' . $esc($line) . '</p>';
        } else {
            $blocksHtml .= '<p style="margin:0 0 12px 0;font-size:14px;line-height:1.65;color:#3F3F46;">' . $esc($line) . '</p>';
        }
    }
    $flushList();

    $shortTitle = preg_replace('/\s*—\s*Millán Chiclana.*$/i', '', $subject) ?: $subject;

    return '<!DOCTYPE html><html lang="es"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1.0">'
        . '<title>' . $esc($subject) . '</title></head>'
        . '<body style="margin:0;padding:0;background-color:#F4F4F5;font-family:-apple-system,BlinkMacSystemFont,\'Segoe UI\',Roboto,Helvetica,Arial,sans-serif;">'
        . '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background-color:#F4F4F5;padding:28px 12px;">'
        . '<tr><td align="center">'
        . '<table role="presentation" width="600" cellpadding="0" cellspacing="0" style="max-width:600px;width:100%;background:#FFFFFF;border-radius:20px;overflow:hidden;border:1px solid #E5E7EB;box-shadow:0 8px 24px rgba(0,0,0,0.06);">'
        // Cabecera corporativa
        . '<tr><td style="background:#111111;padding:24px 28px;text-align:center;">'
        . '<div style="display:inline-block;background:#FFFFFF;padding:8px 18px;border-radius:12px;margin-bottom:12px;">'
        . '<img src="https://millanchiclana.com/assets/img/logo-millan.png" alt="Millán Chiclana" height="38" style="display:block;height:38px;width:auto;border:0;" />'
        . '</div>'
        . '<div style="font-size:11px;font-weight:800;letter-spacing:1.6px;text-transform:uppercase;color:#A1A1AA;">Área Privada · Portal de Clientes</div>'
        . '<div style="font-size:18px;font-weight:800;color:#FFFFFF;margin-top:6px;">' . $esc($shortTitle) . '</div>'
        . '</td></tr>'
        // Contenido
        . '<tr><td style="padding:28px 28px 22px 28px;">'
        . $blocksHtml
        . '</td></tr>'
        // Pie corporativo
        . '<tr><td style="background:#F9FAFB;border-top:1px solid #E5E7EB;padding:18px 28px;text-align:center;">'
        . '<p style="margin:0 0 4px 0;font-size:12px;font-weight:800;color:#18181B;">Millán Servicios Montajes e Interiorismos S.L.</p>'
        . '<p style="margin:0 0 6px 0;font-size:11px;color:#71717A;">Pol. Ind. Pelagatos · Av. Bahía de Algeciras N23 (Exposición) y N16 (Almacén) · 11130 Chiclana de la Frontera (Cádiz)</p>'
        . '<p style="margin:0;font-size:11px;color:#52525B;">Tel. <strong>956 53 61 04</strong> · <a href="mailto:millan@millanchiclana.com" style="color:#111111;font-weight:700;text-decoration:none;">millan@millanchiclana.com</a> · <a href="https://millanchiclana.com" style="color:#111111;font-weight:700;text-decoration:none;">millanchiclana.com</a></p>'
        . '</td></tr>'
        . '</table>'
        . '<p style="margin:14px 0 0 0;font-size:11px;color:#A1A1AA;text-align:center;">Este correo ha sido enviado automáticamente desde el Portal de Clientes de Millán Chiclana.</p>'
        . '</td></tr></table></body></html>';
}

function buildMultipartEmail(string $bodyText, string $bodyHtml): array
{
    $boundary = 'millan_' . bin2hex(random_bytes(12));
    $payload = "--{$boundary}\r\n"
        . "Content-Type: text/plain; charset=UTF-8\r\n"
        . "Content-Transfer-Encoding: base64\r\n\r\n"
        . chunk_split(base64_encode($bodyText)) . "\r\n"
        . "--{$boundary}\r\n"
        . "Content-Type: text/html; charset=UTF-8\r\n"
        . "Content-Transfer-Encoding: base64\r\n\r\n"
        . chunk_split(base64_encode($bodyHtml)) . "\r\n"
        . "--{$boundary}--";
    return [$boundary, $payload];
}

/**
 * Cliente SMTP ligero en PHP puro (soporta STARTTLS, SSL y AUTH LOGIN sin dependencias externas).
 */
function sendViaSmtp(array $cfg, string $to, string $subject, string $bodyText, string $bodyHtml = ''): bool
{
    $to = trim(str_replace(["\r", "\n"], '', $to));
    $subject = trim(str_replace(["\r", "\n"], ' ', $subject));
    $host = trim((string) ($cfg['smtp_host'] ?? ''));
    $port = (int) ($cfg['smtp_port'] ?? 587);
    $user = trim((string) ($cfg['smtp_user'] ?? ''));
    $pass = (string) ($cfg['smtp_pass'] ?? '');
    $enc  = strtolower(trim((string) ($cfg['smtp_encryption'] ?? 'tls')));
    $from = trim(str_replace(["\r", "\n"], '', (string) ($cfg['mail_from'] ?? PORTAL_FROM_EMAIL))) ?: PORTAL_FROM_EMAIL;

    if ($host === '' || $port <= 0) {
        return false;
    }

    $target = ($enc === 'ssl' ? 'ssl://' : '') . $host . ':' . $port;
    $fp = @stream_socket_client($target, $errno, $errstr, 10);
    if (!$fp) {
        return false;
    }
    stream_set_timeout($fp, 10);

    $read = static function () use ($fp): string {
        $resp = '';
        while ($line = fgets($fp, 515)) {
            $resp .= $line;
            if (strlen($line) < 4 || $line[3] === ' ') {
                break;
            }
        }
        return $resp;
    };
    $cmd = static function (string $c) use ($fp, $read): string {
        fwrite($fp, $c . "\r\n");
        return $read();
    };

    if (!str_starts_with($read(), '220')) {
        fclose($fp);
        return false;
    }
    $cmd('EHLO millanchiclana.com');
    if ($enc === 'tls') {
        $r = $cmd('STARTTLS');
        if (!str_starts_with($r, '220') || !@stream_socket_enable_crypto($fp, true, STREAM_CRYPTO_METHOD_TLS_CLIENT)) {
            fclose($fp);
            return false;
        }
        $cmd('EHLO millanchiclana.com');
    }
    if ($user !== '') {
        $cmd('AUTH LOGIN');
        $cmd(base64_encode($user));
        $authR = $cmd(base64_encode($pass));
        if (!str_starts_with($authR, '235')) {
            fclose($fp);
            return false;
        }
    }

    $cmd("MAIL FROM:<{$from}>");
    $rcpt = $cmd("RCPT TO:<{$to}>");
    if (!str_starts_with($rcpt, '250') && !str_starts_with($rcpt, '251')) {
        fclose($fp);
        return false;
    }
    $cmd('DATA');
    $encSubject = '=?UTF-8?B?' . base64_encode($subject) . '?=';
    $html = $bodyHtml !== '' ? $bodyHtml : buildCorporateEmailHtml($subject, $bodyText);
    [$boundary, $mimePayload] = buildMultipartEmail($bodyText, $html);
    $msg = "From: Millán Chiclana <{$from}>\r\n"
        . "To: <{$to}>\r\n"
        . "Subject: {$encSubject}\r\n"
        . "MIME-Version: 1.0\r\n"
        . "Content-Type: multipart/alternative; boundary=\"{$boundary}\"\r\n\r\n"
        . $mimePayload . "\r\n.";
    $sent = $cmd($msg);
    $cmd('QUIT');
    fclose($fp);
    return str_starts_with($sent, '250');
}

function getPortalSettings(PDO $pdo): array
{
    $defaults = [
        'bank_holder'           => PORTAL_BANK_HOLDER,
        'bank_iban'             => PORTAL_BANK_IBAN,
        'contact_email'         => PORTAL_ADMIN_EMAIL,
        'global_banner_enabled' => '0',
        'global_banner_text'    => '',
        'global_banner_style'   => 'info',
        'mail_mode'             => 'native',
        'mail_from'             => PORTAL_FROM_EMAIL,
        'smtp_host'             => '',
        'smtp_port'             => '587',
        'smtp_user'             => '',
        'smtp_pass'             => '',
        'smtp_encryption'       => 'tls',
        'audit_retention_days'  => 'never',
    ];
    try {
        $rows = $pdo->query('SELECT key, value FROM portal_settings')->fetchAll();
        foreach ($rows as $r) {
            $defaults[$r['key']] = $r['value'];
        }
    } catch (Throwable $e) {
    }
    return $defaults;
}

function purgeExpiredTrashDocuments(PDO $pdo): int
{
    $stmt = $pdo->query("SELECT id, file_name FROM documents WHERE deleted_at != '' AND deleted_at < datetime('now', '-14 days')");
    $expired = $stmt->fetchAll();
    if (!$expired) {
        return 0;
    }
    $del = $pdo->prepare('DELETE FROM documents WHERE id = ?');
    $pdfDir = pdfStorageDir();
    foreach ($expired as $doc) {
        $filePath = $pdfDir . '/' . basename((string) $doc['file_name']);
        if (is_file($filePath)) {
            @unlink($filePath);
        }
        $del->execute([(int) $doc['id']]);
    }
    return count($expired);
}

function pruneAuditLogsByRetention(PDO $pdo): int
{
    $settings = getPortalSettings($pdo);
    $ret = (string) ($settings['audit_retention_days'] ?? 'never');
    if (!in_array($ret, ['7', '14', '30', '90'], true)) {
        return 0;
    }
    $days = (int) $ret;
    $stmt = $pdo->prepare("DELETE FROM activity_logs WHERE created_at < datetime('now', '-' || ? || ' days')");
    $stmt->execute([$days]);
    return $stmt->rowCount();
}

function logActivity(PDO $pdo, ?array $actor, string $action, string $details = ''): void
{
    try {
        $ip = cleanText($_SERVER['REMOTE_ADDR'] ?? '', 45);
        $pdo->prepare('INSERT INTO activity_logs (user_id, actor_name, actor_role, action, details, ip_address) VALUES (?, ?, ?, ?, ?, ?)')
            ->execute([
                $actor ? (int) $actor['id'] : null,
                $actor ? (string) $actor['name'] : 'Sistema',
                $actor ? (string) $actor['role'] : 'system',
                $action,
                cleanText($details, 400),
                $ip,
            ]);
    } catch (Throwable $e) {
    }
}

/**
 * Envía un correo electrónico desde el servidor (mail() nativo o SMTP configurado en Ajustes).
 */
function sendPortalEmail(string $to, string $subject, string $bodyText, ?PDO $pdo = null): bool
{
    if (isLocalhostEnv()) {
        return false;
    }
    $to = trim(str_replace(["\r", "\n"], '', $to));
    $subject = trim(str_replace(["\r", "\n"], ' ', $subject));
    if (!filter_var($to, FILTER_VALIDATE_EMAIL)) {
        return false;
    }
    $bodyHtml = buildCorporateEmailHtml($subject, $bodyText);
    $cfg = $pdo ? getPortalSettings($pdo) : [];
    if (($cfg['mail_mode'] ?? 'native') === 'smtp' && !empty($cfg['smtp_host'])) {
        if (sendViaSmtp($cfg, $to, $subject, $bodyText, $bodyHtml)) {
            return true;
        }
    }
    $from = trim(str_replace(["\r", "\n"], '', !empty($cfg['mail_from']) ? (string) $cfg['mail_from'] : PORTAL_FROM_EMAIL));
    $replyTo = trim(str_replace(["\r", "\n"], '', !empty($cfg['contact_email']) ? (string) $cfg['contact_email'] : PORTAL_ADMIN_EMAIL));
    [$boundary, $mimePayload] = buildMultipartEmail($bodyText, $bodyHtml);
    $headers = [
        'From: Millán Chiclana <' . $from . '>',
        'Reply-To: ' . $replyTo,
        'MIME-Version: 1.0',
        'Content-Type: multipart/alternative; boundary="' . $boundary . '"',
    ];
    return @mail($to, '=?UTF-8?B?' . base64_encode($subject) . '?=', $mimePayload, implode("\r\n", $headers));
}

function getDb(): PDO
{
    static $pdo = null;
    if ($pdo instanceof PDO) {
        return $pdo;
    }

    $dataDir = dirname(__DIR__) . '/data';
    if (!is_dir($dataDir) && !@mkdir($dataDir, 0775, true)) {
        respond(['ok' => false, 'error' => 'No se pudo inicializar el directorio de datos.'], 500);
    }

    $dbPath = $dataDir . '/portal_docs.sqlite';
    $pdo = new PDO('sqlite:' . $dbPath, null, null, [
        PDO::ATTR_ERRMODE            => PDO::ERRMODE_EXCEPTION,
        PDO::ATTR_DEFAULT_FETCH_MODE => PDO::FETCH_ASSOC,
        PDO::ATTR_EMULATE_PREPARES   => false,
    ]);

    $pdo->exec('PRAGMA foreign_keys = ON;');
    $pdo->exec('PRAGMA journal_mode = WAL;');

    initSchemaAndSeed($pdo);
    return $pdo;
}

function initSchemaAndSeed(PDO $pdo): void
{
    $pdo->exec("
        CREATE TABLE IF NOT EXISTS users (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            name TEXT NOT NULL,
            company TEXT NOT NULL DEFAULT '',
            client_code TEXT NOT NULL DEFAULT '',
            cif TEXT NOT NULL DEFAULT '',
            address TEXT NOT NULL DEFAULT '',
            street TEXT NOT NULL DEFAULT '',
            postal_code TEXT NOT NULL DEFAULT '',
            city TEXT NOT NULL DEFAULT '',
            province TEXT NOT NULL DEFAULT '',
            country TEXT NOT NULL DEFAULT 'España',
            phone TEXT NOT NULL DEFAULT '',
            email TEXT NOT NULL UNIQUE,
            password_hash TEXT NOT NULL DEFAULT '',
            role TEXT NOT NULL DEFAULT 'cliente',
            client_type TEXT NOT NULL DEFAULT 'Profesional',
            is_active INTEGER NOT NULL DEFAULT 1,
            email_notifications INTEGER NOT NULL DEFAULT 1,
            session_timeout TEXT NOT NULL DEFAULT '1w',
            theme TEXT NOT NULL DEFAULT 'light',
            password_set INTEGER NOT NULL DEFAULT 0,
            failed_login_attempts INTEGER NOT NULL DEFAULT 0,
            locked_until TEXT NOT NULL DEFAULT '',
            privacy_accepted_at TEXT NOT NULL DEFAULT '',
            created_at TEXT NOT NULL DEFAULT (datetime('now'))
        );
    ");

    // Migraciones seguras para bases de datos ya inicializadas
    $cols = $pdo->query("PRAGMA table_info(users)")->fetchAll();
    $colNames = array_column($cols, 'name');
    $userMigrations = [
        'client_code'           => "ALTER TABLE users ADD COLUMN client_code TEXT NOT NULL DEFAULT ''",
        'address'               => "ALTER TABLE users ADD COLUMN address TEXT NOT NULL DEFAULT ''",
        'street'                => "ALTER TABLE users ADD COLUMN street TEXT NOT NULL DEFAULT ''",
        'postal_code'           => "ALTER TABLE users ADD COLUMN postal_code TEXT NOT NULL DEFAULT ''",
        'city'                  => "ALTER TABLE users ADD COLUMN city TEXT NOT NULL DEFAULT ''",
        'province'              => "ALTER TABLE users ADD COLUMN province TEXT NOT NULL DEFAULT ''",
        'country'               => "ALTER TABLE users ADD COLUMN country TEXT NOT NULL DEFAULT 'España'",
        'session_timeout'       => "ALTER TABLE users ADD COLUMN session_timeout TEXT NOT NULL DEFAULT '1w'",
        'client_type'           => "ALTER TABLE users ADD COLUMN client_type TEXT NOT NULL DEFAULT 'Profesional'",
        'is_active'             => "ALTER TABLE users ADD COLUMN is_active INTEGER NOT NULL DEFAULT 1",
        'theme'                 => "ALTER TABLE users ADD COLUMN theme TEXT NOT NULL DEFAULT 'light'",
        'failed_login_attempts' => "ALTER TABLE users ADD COLUMN failed_login_attempts INTEGER NOT NULL DEFAULT 0",
        'locked_until'          => "ALTER TABLE users ADD COLUMN locked_until TEXT NOT NULL DEFAULT ''",
        'privacy_accepted_at'   => "ALTER TABLE users ADD COLUMN privacy_accepted_at TEXT NOT NULL DEFAULT ''",
        'internal_notes'        => "ALTER TABLE users ADD COLUMN internal_notes TEXT NOT NULL DEFAULT ''",
        'email_direct_link'     => "ALTER TABLE users ADD COLUMN email_direct_link INTEGER NOT NULL DEFAULT 1",
        'can_view_stats'        => "ALTER TABLE users ADD COLUMN can_view_stats INTEGER NOT NULL DEFAULT 0",
        'staff_sede'            => "ALTER TABLE users ADD COLUMN staff_sede TEXT NOT NULL DEFAULT 'Ambas Sedes'",
    ];
    foreach ($userMigrations as $col => $sql) {
        if (!in_array($col, $colNames, true)) {
            $pdo->exec($sql);
        }
    }

    // Garantizar a nivel de base de datos que no existan dos clientes con el mismo CIF/DNI
    $pdo->exec("CREATE UNIQUE INDEX IF NOT EXISTS idx_users_client_cif_unique ON users(cif) WHERE cif != '' AND role = 'cliente';");

    $pdo->exec("
        CREATE TABLE IF NOT EXISTS password_tokens (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            user_id INTEGER NOT NULL,
            code_hash TEXT NOT NULL,
            expires_at TEXT NOT NULL,
            used INTEGER NOT NULL DEFAULT 0,
            failed_attempts INTEGER NOT NULL DEFAULT 0,
            created_at TEXT NOT NULL DEFAULT (datetime('now')),
            FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
        );
    ");
    $ptCols = array_column($pdo->query("PRAGMA table_info(password_tokens)")->fetchAll(), 'name');
    if (!in_array('failed_attempts', $ptCols, true)) {
        $pdo->exec("ALTER TABLE password_tokens ADD COLUMN failed_attempts INTEGER NOT NULL DEFAULT 0");
    }

    $pdo->exec("
        CREATE TABLE IF NOT EXISTS documents (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            user_id INTEGER NOT NULL,
            doc_number TEXT NOT NULL UNIQUE,
            doc_type TEXT NOT NULL,
            title TEXT NOT NULL,
            doc_date TEXT NOT NULL,
            amount REAL NOT NULL DEFAULT 0,
            status TEXT NOT NULL DEFAULT 'Pendiente',
            sede TEXT NOT NULL DEFAULT 'Sede Exposición (N23)',
            notes TEXT NOT NULL DEFAULT '',
            file_name TEXT NOT NULL,
            original_name TEXT NOT NULL,
            file_size INTEGER NOT NULL DEFAULT 0,
            is_seen_by_client INTEGER NOT NULL DEFAULT 0,
            first_seen_at TEXT NOT NULL DEFAULT '',
            client_accepted_at TEXT NOT NULL DEFAULT '',
            created_at TEXT NOT NULL DEFAULT (datetime('now')),
            updated_at TEXT NOT NULL DEFAULT (datetime('now')),
            FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
        );
    ");

    $docCols = array_column($pdo->query("PRAGMA table_info(documents)")->fetchAll(), 'name');
    if (!in_array('first_seen_at', $docCols, true)) {
        $pdo->exec("ALTER TABLE documents ADD COLUMN first_seen_at TEXT NOT NULL DEFAULT ''");
    }
    if (!in_array('internal_notes', $docCols, true)) {
        $pdo->exec("ALTER TABLE documents ADD COLUMN internal_notes TEXT NOT NULL DEFAULT ''");
    }
    if (!in_array('due_date', $docCols, true)) {
        $pdo->exec("ALTER TABLE documents ADD COLUMN due_date TEXT NOT NULL DEFAULT ''");
    }
    if (!in_array('deleted_at', $docCols, true)) {
        $pdo->exec("ALTER TABLE documents ADD COLUMN deleted_at TEXT NOT NULL DEFAULT ''");
    }

    $pdo->exec("
        CREATE TABLE IF NOT EXISTS notifications (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            user_id INTEGER NOT NULL,
            document_id INTEGER,
            title TEXT NOT NULL,
            message TEXT NOT NULL,
            is_read INTEGER NOT NULL DEFAULT 0,
            created_at TEXT NOT NULL DEFAULT (datetime('now')),
            FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
            FOREIGN KEY (document_id) REFERENCES documents(id) ON DELETE CASCADE
        );
    ");

    $pdo->exec("
        CREATE TABLE IF NOT EXISTS document_inquiries (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            document_id INTEGER NOT NULL,
            user_id INTEGER NOT NULL,
            message TEXT NOT NULL,
            admin_reply TEXT NOT NULL DEFAULT '',
            replied_at TEXT NOT NULL DEFAULT '',
            status TEXT NOT NULL DEFAULT 'Abierta',
            created_at TEXT NOT NULL DEFAULT (datetime('now')),
            FOREIGN KEY (document_id) REFERENCES documents(id) ON DELETE CASCADE,
            FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
        );
    ");

    $inqCols = array_column($pdo->query("PRAGMA table_info(document_inquiries)")->fetchAll(), 'name');
    if (!in_array('admin_reply', $inqCols, true)) {
        $pdo->exec("ALTER TABLE document_inquiries ADD COLUMN admin_reply TEXT NOT NULL DEFAULT ''");
    }
    if (!in_array('replied_at', $inqCols, true)) {
        $pdo->exec("ALTER TABLE document_inquiries ADD COLUMN replied_at TEXT NOT NULL DEFAULT ''");
    }

    $pdo->exec("
        CREATE TABLE IF NOT EXISTS portal_settings (
            key TEXT PRIMARY KEY,
            value TEXT NOT NULL DEFAULT ''
        );
    ");

    $pdo->exec("
        CREATE TABLE IF NOT EXISTS activity_logs (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            user_id INTEGER,
            actor_name TEXT NOT NULL DEFAULT '',
            actor_role TEXT NOT NULL DEFAULT '',
            action TEXT NOT NULL,
            details TEXT NOT NULL DEFAULT '',
            ip_address TEXT NOT NULL DEFAULT '',
            created_at TEXT NOT NULL DEFAULT (datetime('now'))
        );
    ");

    // Asegurar que exista cuenta de empleado/comercial de prueba si no existe
    $empCheck = $pdo->prepare('SELECT id FROM users WHERE email = ?');
    $empCheck->execute(['comercial@millanchiclana.com']);
    if (!$empCheck->fetch() && (int) $pdo->query('SELECT COUNT(*) FROM users')->fetchColumn() > 0) {
        $pdo->prepare('
            INSERT INTO users (name, company, cif, address, phone, email, password_hash, role, email_notifications, password_set)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ')->execute([
            'Comercial Millán Chiclana',
            'Millán Servicios Montajes e Interiorismos S.L.',
            'B72232101',
            'Av. Bahía de Algeciras N23, 11130 Chiclana de la Frontera',
            '956 53 61 04',
            'comercial@millanchiclana.com',
            password_hash('Comercial2026!', PASSWORD_DEFAULT),
            'empleado',
            1,
            1,
        ]);
    }

    $count = (int) $pdo->query('SELECT COUNT(*) FROM users')->fetchColumn();
    if ($count > 0) {
        return;
    }

    // Sembrar Admin + Empleado + 1 Cliente activo + 1 Cliente pendiente de activar contraseña
    $insUser = $pdo->prepare('
        INSERT INTO users (name, company, cif, address, street, postal_code, city, province, country, phone, email, password_hash, role, email_notifications, password_set)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ');

    $insUser->execute([
        'Millán Servicios Montajes e Interiorismos S.L.',
        'Millán Chiclana',
        'B72232101',
        'Av. Bahía de Algeciras N23, 11130 Chiclana de la Frontera (Cádiz), España',
        'Av. Bahía de Algeciras N23',
        '11130',
        'Chiclana de la Frontera',
        'Cádiz',
        'España',
        '956 53 61 04',
        'admin@millanchiclana.com',
        password_hash('Admin2026!', PASSWORD_DEFAULT),
        'admin',
        1,
        1,
    ]);

    $insUser->execute([
        'Comercial Millán Chiclana',
        'Millán Servicios Montajes e Interiorismos S.L.',
        'B72232101',
        'Av. Bahía de Algeciras N23, 11130 Chiclana de la Frontera (Cádiz), España',
        'Av. Bahía de Algeciras N23',
        '11130',
        'Chiclana de la Frontera',
        'Cádiz',
        'España',
        '956 53 61 04',
        'comercial@millanchiclana.com',
        password_hash('Comercial2026!', PASSWORD_DEFAULT),
        'empleado',
        1,
        1,
    ]);

    $insUser->execute([
        'Reformas Bahía S.L. (Carlos Mendoza)',
        'Reformas Bahía S.L.',
        'B11987654',
        'C/ La Vega 45, 11130 Chiclana de la Frontera (Cádiz), España',
        'C/ La Vega 45',
        '11130',
        'Chiclana de la Frontera',
        'Cádiz',
        'España',
        '654 321 987',
        'cliente@millanchiclana.com',
        password_hash('Millan2026!', PASSWORD_DEFAULT),
        'cliente',
        1,
        1,
    ]);
    $demoClientId = (int) $pdo->lastInsertId();

    $insUser->execute([
        'Construcciones La Barrosa S.L. (Laura Domínguez)',
        'Construcciones La Barrosa S.L.',
        'B11445566',
        'Camino de la Laguna 18, 11139 Chiclana de la Frontera (Cádiz), España',
        'Camino de la Laguna 18',
        '11139',
        'Chiclana de la Frontera',
        'Cádiz',
        'España',
        '611 223 344',
        'nuevo@millanchiclana.com',
        '',
        'cliente',
        1,
        0,
    ]);
    $pendingClientId = (int) $pdo->lastInsertId();

    $pdfDir = pdfStorageDir();
    $insDoc = $pdo->prepare("
        INSERT INTO documents
            (user_id, doc_number, doc_type, title, doc_date, amount, status, sede, notes, file_name, original_name, file_size, is_seen_by_client)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ");
    $insNotif = $pdo->prepare("
        INSERT INTO notifications (user_id, document_id, title, message, is_read)
        VALUES (?, ?, ?, ?, ?)
    ");

    $samples = [
        [
            'user_id'        => $demoClientId,
            'client_name'    => 'Carlos Mendoza',
            'client_company' => 'Reformas Bahía S.L.',
            'doc_number'     => 'FAC-2026-0148',
            'doc_type'       => 'Factura',
            'title'          => 'Suministro Porcelánico 60x120 y Plato de Ducha — Villa Sancti Petri',
            'doc_date'       => '2026-12-18',
            'amount'         => 3480.50,
            'status'         => 'Pendiente',
            'sede'           => 'Sede Exposición (N23)',
            'notes'          => 'Vencimiento a 30 días. Incluye transporte a pie de obra en Novo Sancti Petri.',
            'seen'           => 0,
        ],
        [
            'user_id'        => $demoClientId,
            'client_name'    => 'Carlos Mendoza',
            'client_company' => 'Reformas Bahía S.L.',
            'doc_number'     => 'PRE-2026-0094',
            'doc_type'       => 'Presupuesto',
            'title'          => 'Insertable de Leña Doble Combustión + Kit Tubería Inox',
            'doc_date'       => '2026-12-10',
            'amount'         => 2190.00,
            'status'         => 'Pendiente',
            'sede'           => 'Sede Exposición (N23)',
            'notes'          => 'Validez del presupuesto: 30 días. Puedes aceptarlo directamente desde el portal.',
            'seen'           => 0,
        ],
        [
            'user_id'        => $demoClientId,
            'client_name'    => 'Carlos Mendoza',
            'client_company' => 'Reformas Bahía S.L.',
            'doc_number'     => 'ALB-2026-0312',
            'doc_type'       => 'Albarán',
            'title'          => 'Entrega 40 sacos cemento cola C2TE S1 y 2 palets ladrillo hueco',
            'doc_date'       => '2026-11-22',
            'amount'         => 1245.00,
            'status'         => 'Entregado',
            'sede'           => 'Sede Almacén (N16)',
            'notes'          => 'Recogido en Nave N16 por camión propio. Firmado por encargado de obra.',
            'seen'           => 1,
        ],
        [
            'user_id'        => $demoClientId,
            'client_name'    => 'Carlos Mendoza',
            'client_company' => 'Reformas Bahía S.L.',
            'doc_number'     => 'FAC-2026-0115',
            'doc_type'       => 'Factura',
            'title'          => 'Pavimento Exterior Antideslizante C3 — Piscina Conil',
            'doc_date'       => '2026-10-14',
            'amount'         => 4120.00,
            'status'         => 'Pagada',
            'sede'           => 'Ambas Sedes',
            'notes'          => 'Factura abonada por transferencia bancaria.',
            'seen'           => 1,
        ],
        [
            'user_id'        => $demoClientId,
            'client_name'    => 'Carlos Mendoza',
            'client_company' => 'Reformas Bahía S.L.',
            'doc_number'     => 'FAC-2025-0482',
            'doc_type'       => 'Factura',
            'title'          => 'Reforma Integral Cocina y Baño — Centro Chiclana',
            'doc_date'       => '2025-11-08',
            'amount'         => 5640.00,
            'status'         => 'Pagada',
            'sede'           => 'Sede Exposición (N23)',
            'notes'          => 'Histórico ejercicio 2025.',
            'seen'           => 1,
        ],
        [
            'user_id'        => $pendingClientId,
            'client_name'    => 'Laura Domínguez',
            'client_company' => 'Construcciones La Barrosa S.L.',
            'doc_number'     => 'FAC-2026-0149',
            'doc_type'       => 'Factura',
            'title'          => 'Primera Factura — Áridos, Mortero Monocapa y Ferralla',
            'doc_date'       => '2026-12-20',
            'amount'         => 1890.00,
            'status'         => 'Pendiente',
            'sede'           => 'Sede Almacén (N16)',
            'notes'          => 'Cuenta creada automáticamente con la primera factura. Solicita tu contraseña por email para acceder.',
            'seen'           => 0,
        ],
    ];

    foreach ($samples as $s) {
        $safeFile = preg_replace('/[^A-Za-z0-9_-]/', '_', $s['doc_number']) . '.pdf';
        $fullPath = $pdfDir . '/' . $safeFile;
        generateSamplePdf($fullPath, $s);
        $size = is_file($fullPath) ? (int) filesize($fullPath) : 0;

        $insDoc->execute([
            $s['user_id'],
            $s['doc_number'],
            $s['doc_type'],
            $s['title'],
            $s['doc_date'],
            $s['amount'],
            $s['status'],
            $s['sede'],
            $s['notes'],
            $safeFile,
            $s['doc_number'] . '.pdf',
            $size,
            $s['seen'],
        ]);
        $docId = (int) $pdo->lastInsertId();

        if ($s['seen'] === 0) {
            $insNotif->execute([
                $s['user_id'],
                $docId,
                'Nuevo archivo: ' . $s['doc_type'] . ' ' . $s['doc_number'],
                'Tienes disponible "' . $s['title'] . '" en tu Área de Cliente para visualizar y descargar en PDF.',
                0,
            ]);
        }
    }
}

function getAuthenticatedUser(PDO $pdo): ?array
{
    $userId = $_SESSION['portal_user_id'] ?? null;
    if (!$userId) {
        return null;
    }

    $expiresAt = (int) ($_SESSION['portal_expires_at'] ?? 0);
    if ($expiresAt > 0 && time() > $expiresAt) {
        $_SESSION = [];
        session_destroy();
        return null;
    }

    $stmt = $pdo->prepare(
        'SELECT id, name, company, client_code, cif, address, street, postal_code, city, province, country,
                phone, email, role, client_type, is_active,
                email_notifications, email_direct_link, can_view_stats, staff_sede,
                session_timeout, theme, password_set, privacy_accepted_at, created_at
         FROM users WHERE id = ?'
    );
    $stmt->execute([(int) $userId]);
    $user = $stmt->fetch();

    if (!$user || (int) $user['is_active'] === 0) {
        unset($_SESSION['portal_user_id']);
        return null;
    }

    $user['is_active'] = (int) $user['is_active'] === 1;
    $user['email_notifications'] = (int) $user['email_notifications'] === 1;
    $user['email_direct_link'] = !isset($user['email_direct_link']) || (int) $user['email_direct_link'] === 1;
    $user['can_view_stats'] = ($user['role'] === 'admin') || ((int) ($user['can_view_stats'] ?? 0) === 1);
    $user['staff_sede'] = $user['staff_sede'] ?: 'Ambas Sedes';
    $user['password_set'] = (int) $user['password_set'] === 1;
    $user['theme'] = ($user['theme'] ?? 'light') === 'dark' ? 'dark' : 'light';
    $user['session_timeout'] = in_array($user['session_timeout'] ?? '', SESSION_TIMEOUTS, true)
        ? $user['session_timeout']
        : '1w';
    return $user;
}

function requireAuth(PDO $pdo): array
{
    $user = getAuthenticatedUser($pdo);
    if (!$user) {
        respond(['ok' => false, 'error' => 'Sesión no iniciada. Inicia sesión para continuar.'], 401);
    }
    return $user;
}

function isStaffRole(string $role): bool
{
    return $role === 'admin' || $role === 'empleado';
}

function requireStaff(PDO $pdo): array
{
    $user = requireAuth($pdo);
    if (!isStaffRole($user['role'])) {
        respond(['ok' => false, 'error' => 'Acceso restringido al personal de Millán Chiclana.'], 403);
    }
    return $user;
}

function requireAdmin(PDO $pdo): array
{
    $user = requireAuth($pdo);
    if ($user['role'] !== 'admin') {
        respond(['ok' => false, 'error' => 'Acción reservada exclusivamente al Administrador.'], 403);
    }
    return $user;
}

function handleUploadedPdf(string $docNumber, array $docInfoForFallback, bool $required = false): ?array
{
    if (!isset($_FILES['pdf_file']) || $_FILES['pdf_file']['error'] === UPLOAD_ERR_NO_FILE) {
        if ($required) {
            // Si no se adjunta archivo en una prueba rápida, generar PDF automático con los datos
            $safeName = preg_replace('/[^A-Za-z0-9_-]/', '_', $docNumber) . '_' . bin2hex(random_bytes(3)) . '.pdf';
            $dest = pdfStorageDir() . '/' . $safeName;
            generateSamplePdf($dest, $docInfoForFallback);
            return [
                'file_name'     => $safeName,
                'original_name' => $docNumber . '.pdf',
                'file_size'     => (int) filesize($dest),
            ];
        }
        return null;
    }

    $file = $_FILES['pdf_file'];
    if ($file['error'] !== UPLOAD_ERR_OK) {
        respond(['ok' => false, 'error' => 'Error al subir el archivo PDF (código ' . $file['error'] . ').'], 422);
    }

    if ((int) $file['size'] > 15 * 1024 * 1024) {
        respond(['ok' => false, 'error' => 'El archivo PDF supera el límite máximo de 15 MB.'], 422);
    }

    if (!is_uploaded_file($file['tmp_name'])) {
        respond(['ok' => false, 'error' => 'Origen de archivo no válido.'], 422);
    }

    $head = file_get_contents($file['tmp_name'], false, null, 0, 5);
    if ($head !== '%PDF-') {
        respond(['ok' => false, 'error' => 'El archivo seleccionado no es un PDF válido.'], 422);
    }

    if (class_exists('finfo')) {
        $finfo = new finfo(FILEINFO_MIME_TYPE);
        $mime = (string) $finfo->file($file['tmp_name']);
        if (!in_array($mime, ['application/pdf', 'application/x-pdf'], true)) {
            respond(['ok' => false, 'error' => 'El contenido del archivo no corresponde a un documento PDF válido.'], 422);
        }
    }

    $safeName = preg_replace('/[^A-Za-z0-9_-]/', '_', $docNumber) . '_' . bin2hex(random_bytes(4)) . '.pdf';
    $dest = pdfStorageDir() . '/' . $safeName;

    if (!move_uploaded_file($file['tmp_name'], $dest)) {
        respond(['ok' => false, 'error' => 'No se pudo guardar el archivo PDF en el servidor.'], 500);
    }

    $orig = cleanText(basename((string) $file['name']), 160);
    if (!str_ends_with(strtolower($orig), '.pdf')) {
        $orig .= '.pdf';
    }

    return [
        'file_name'     => $safeName,
        'original_name' => $orig,
        'file_size'     => (int) filesize($dest),
    ];
}

function generateNextDocNumber(PDO $pdo, string $docType, string $docDate): string
{
    $year = substr($docDate, 0, 4);
    if (!preg_match('/^\d{4}$/', $year)) {
        $year = date('Y');
    }
    $prefix = match ($docType) {
        'Factura Proforma'      => "PRO-{$year}-",
        'Factura Rectificativa' => "REC-{$year}-",
        'Factura Simplificada'  => "FSI-{$year}-",
        'Presupuesto'           => "PRE-{$year}-",
        'Albarán'               => "ALB-{$year}-",
        'Pedido'                => "PED-{$year}-",
        'Nota de Abono'         => "ABO-{$year}-",
        'Otro documento'        => "DOC-{$year}-",
        default                 => "FAC-{$year}-",
    };

    $stmt = $pdo->prepare('SELECT doc_number FROM documents WHERE doc_number LIKE ? ORDER BY id DESC LIMIT 1');
    $stmt->execute([$prefix . '%']);
    $last = $stmt->fetchColumn();

    $nextNum = 1;
    if (is_string($last) && preg_match('/-(\d+)$/', $last, $m)) {
        $nextNum = ((int) $m[1]) + 1;
    }

    do {
        $candidate = sprintf('%s%04d', $prefix, $nextNum);
        $chk = $pdo->prepare('SELECT COUNT(*) FROM documents WHERE doc_number = ?');
        $chk->execute([$candidate]);
        $exists = (int) $chk->fetchColumn() > 0;
        $nextNum++;
    } while ($exists);

    return $candidate;
}

try {
    $pdo = getDb();
    $action = $_GET['action'] ?? '';
    $method = $_SERVER['REQUEST_METHOD'] ?? 'GET';
    verifyCsrfIfAuthenticated($method, (string) $action);

    switch ($action) {
        case 'health':
            respond(['ok' => true, 'engine' => 'php-sqlite', 'localhost' => isLocalhostEnv(), 'csrf_token' => getCsrfToken()]);

        case 'send_support_email':
            if ($method !== 'POST') {
                respond(['ok' => false, 'error' => 'Método no permitido.'], 405);
            }
            $currentUser = getAuthenticatedUser($pdo);
            $body = getJsonBody();

            $senderName = cleanText($body['name'] ?? ($currentUser['name'] ?? ''), 140);
            $senderEmail = strtolower(cleanText($body['email'] ?? ($currentUser['email'] ?? ''), 160));
            $senderPhone = cleanText($body['phone'] ?? ($currentUser['phone'] ?? ''), 30);
            $subject = cleanText($body['subject'] ?? '', 120);
            $message = cleanText($body['message'] ?? '', 2000);

            if (mb_strlen($senderName) < 2) {
                respond(['ok' => false, 'error' => 'Introduce tu nombre o razón social.'], 422);
            }
            if (!filter_var($senderEmail, FILTER_VALIDATE_EMAIL)) {
                respond(['ok' => false, 'error' => 'Introduce un correo electrónico válido para poder responderte.'], 422);
            }
            if (mb_strlen($subject) < 3) {
                respond(['ok' => false, 'error' => 'El asunto debe tener al menos 3 caracteres.'], 422);
            }
            if (mb_strlen($message) < 10) {
                respond(['ok' => false, 'error' => 'Escribe tu mensaje con un poco más de detalle (mínimo 10 caracteres).'], 422);
            }

            // Cooldown anti-spam de 60 segundos por sesión en producción
            $lastSupportTs = (int) ($_SESSION['portal_last_support_ts'] ?? 0);
            if (!isLocalhostEnv() && (time() - $lastSupportTs) < 60) {
                respond(['ok' => false, 'error' => 'Acabas de enviar un mensaje. Espera unos segundos antes de enviar otro.'], 429);
            }
            $_SESSION['portal_last_support_ts'] = time();

            $settings = getPortalSettings($pdo);
            $targetEmail = $settings['contact_email'] ?: PORTAL_ADMIN_EMAIL;
            $cifInfo = !empty($currentUser['cif']) ? " · CIF/DNI: {$currentUser['cif']}" : '';

            $mailBody = "Hola equipo de Millán Chiclana,\n\n"
                . "Se ha recibido un nuevo mensaje desde el Centro de Ayuda del Portal de Clientes:\n"
                . "- Remitente: {$senderName}{$cifInfo}\n"
                . "- Correo: {$senderEmail}\n"
                . "- Teléfono: " . ($senderPhone !== '' ? $senderPhone : 'No indicado') . "\n"
                . "- Asunto: {$subject}\n\n"
                . "Mensaje:\n{$message}\n\n"
                . "Accede al portal en: https://millanchiclana.com/portal-clientes\n\n"
                . "Un saludo,\nMillán Chiclana · Tel. 956 53 61 04";

            sendPortalEmail($targetEmail, "[Ayuda Portal] {$subject} — {$senderName}", $mailBody, $pdo);

            // Notificar también en la campana del Administrador
            $admins = $pdo->query("SELECT id FROM users WHERE role = 'admin' AND is_active = 1")->fetchAll();
            $insN = $pdo->prepare('INSERT INTO notifications (user_id, document_id, title, message, is_read) VALUES (?, NULL, ?, ?, 0)');
            foreach ($admins as $adm) {
                $insN->execute([
                    (int) $adm['id'],
                    "Mensaje de ayuda: {$subject}",
                    "{$senderName} ({$senderEmail}): " . cleanText($message, 160),
                ]);
            }

            if ($currentUser) {
                logActivity($pdo, $currentUser, 'Email de soporte enviado', "Asunto: {$subject} -> {$targetEmail}");
            }
            respond([
                'ok'      => true,
                'message' => "Tu mensaje se ha enviado correctamente a {$targetEmail}. Te responderemos lo antes posible.",
            ]);

        case 'me':
            $user = getAuthenticatedUser($pdo);
            respond(['ok' => true, 'authenticated' => $user !== null, 'user' => $user, 'csrf_token' => getCsrfToken()]);

        case 'login':
            if ($method !== 'POST') {
                respond(['ok' => false, 'error' => 'Método no permitido.'], 405);
            }
            $body = getJsonBody();
            $email = strtolower(cleanText($body['email'] ?? '', 160));
            $password = (string) ($body['password'] ?? '');

            if (!filter_var($email, FILTER_VALIDATE_EMAIL) || $password === '') {
                respond(['ok' => false, 'error' => 'Introduce tu correo electrónico y contraseña.'], 422);
            }

            $stmt = $pdo->prepare('SELECT * FROM users WHERE email = ?');
            $stmt->execute([$email]);
            $user = $stmt->fetch();

            if (!$user) {
                respond(['ok' => false, 'error' => 'No existe ninguna cuenta asociada a este correo. Tu cuenta se crea automáticamente cuando emitimos tu primera factura o documento.'], 401);
            }

            if ((int) $user['is_active'] === 0) {
                respond(['ok' => false, 'error' => 'Tu acceso al Portal de Clientes está temporalmente suspendido. Contacta con Millán Chiclana (956 53 61 04).'], 403);
            }

            if (!empty($user['locked_until']) && strtotime($user['locked_until']) > time()) {
                $mins = max(1, (int) ceil((strtotime($user['locked_until']) - time()) / 60));
                respond(['ok' => false, 'error' => "Acceso bloqueado temporalmente tras varios intentos fallidos. Inténtalo de nuevo en {$mins} min."], 429);
            }

            if ((int) $user['password_set'] === 0 || $user['password_hash'] === '') {
                respond([
                    'ok'               => false,
                    'needs_activation' => true,
                    'error'            => 'Tu cuenta ya está creada, pero aún no has establecido tu contraseña. Pulsa en "Solicitar Contraseña" para recibir el código en tu correo electrónico.',
                ], 403);
            }

            if (!password_verify($password, $user['password_hash'])) {
                $attempts = ((int) $user['failed_login_attempts']) + 1;
                if ($attempts >= MAX_LOGIN_ATTEMPTS) {
                    $lockUntil = date('Y-m-d H:i:s', time() + LOCKOUT_SECONDS);
                    $pdo->prepare('UPDATE users SET failed_login_attempts = ?, locked_until = ? WHERE id = ?')
                        ->execute([$attempts, $lockUntil, (int) $user['id']]);
                    respond(['ok' => false, 'error' => 'Has superado los 5 intentos fallidos. Tu acceso queda bloqueado durante 15 minutos por seguridad.'], 429);
                }
                $pdo->prepare('UPDATE users SET failed_login_attempts = ? WHERE id = ?')
                    ->execute([$attempts, (int) $user['id']]);
                $left = MAX_LOGIN_ATTEMPTS - $attempts;
                respond(['ok' => false, 'error' => "Contraseña incorrecta. Te quedan {$left} " . ($left === 1 ? 'intento' : 'intentos') . ' antes del bloqueo temporal.'], 401);
            }

            $pdo->prepare("UPDATE users SET failed_login_attempts = 0, locked_until = '' WHERE id = ?")
                ->execute([(int) $user['id']]);

            session_regenerate_id(true);
            $_SESSION['portal_user_id'] = (int) $user['id'];
            $_SESSION['portal_csrf_token'] = bin2hex(random_bytes(32));
            applySessionCookiePolicy((string) ($user['session_timeout'] ?? '1w'));
            $authedUser = getAuthenticatedUser($pdo);
            logActivity($pdo, $authedUser, 'Inicio de sesión', 'Acceso correcto al portal');
            respond(['ok' => true, 'user' => $authedUser, 'csrf_token' => getCsrfToken(), 'message' => 'Sesión iniciada correctamente.']);

        case 'request_password':
            if ($method !== 'POST') {
                respond(['ok' => false, 'error' => 'Método no permitido.'], 405);
            }
            $body = getJsonBody();
            $email = strtolower(cleanText($body['email'] ?? '', 160));
            if (!filter_var($email, FILTER_VALIDATE_EMAIL)) {
                respond(['ok' => false, 'error' => 'Introduce un correo electrónico válido.'], 422);
            }

            $stmt = $pdo->prepare('SELECT id, name, email FROM users WHERE email = ?');
            $stmt->execute([$email]);
            $user = $stmt->fetch();

            if (!$user) {
                respond([
                    'ok'    => false,
                    'error' => 'No encontramos ninguna cuenta con ese correo electrónico. Tu usuario se crea automáticamente al emitir tu primera factura en Millán Chiclana.',
                ], 404);
            }

            // Cooldown anti-spam de 60 segundos en producción
            if (!isLocalhostEnv()) {
                $recentStmt = $pdo->prepare('SELECT created_at FROM password_tokens WHERE user_id = ? ORDER BY id DESC LIMIT 1');
                $recentStmt->execute([(int) $user['id']]);
                $lastCreated = $recentStmt->fetchColumn();
                if ($lastCreated && (time() - (strtotime((string) $lastCreated) ?: 0)) < 60) {
                    respond(['ok' => false, 'error' => 'Ya enviamos un código hace menos de 1 minuto. Espera unos segundos antes de solicitar otro.'], 429);
                }
            }

            // Invalidar códigos previos y generar código de 6 dígitos válido 30 minutos
            $pdo->prepare('UPDATE password_tokens SET used = 1 WHERE user_id = ?')->execute([(int) $user['id']]);
            $code = str_pad((string) random_int(0, 999999), 6, '0', STR_PAD_LEFT);
            $expiresAt = date('Y-m-d H:i:s', time() + 1800);

            $pdo->prepare('INSERT INTO password_tokens (user_id, code_hash, expires_at) VALUES (?, ?, ?)')
                ->execute([(int) $user['id'], password_hash($code, PASSWORD_DEFAULT), $expiresAt]);

            $mailBody = "Hola {$user['name']},\n\n"
                . "Has solicitado establecer o recuperar tu contraseña para el Portal de Clientes de Millán Chiclana.\n\n"
                . "Tu código de verificación es: {$code}\n"
                . "(Válido durante 30 minutos)\n\n"
                . "Introduce este código en el portal junto con tu nueva contraseña para acceder a tus facturas, presupuestos y albaranes.\n\n"
                . "Un saludo,\nMillán Chiclana · Tel. 956 53 61 04";

            $mailSent = sendPortalEmail($user['email'], 'Código de acceso — Portal de Clientes Millán Chiclana', $mailBody);

            $resp = [
                'ok'        => true,
                'mail_sent' => $mailSent,
                'message'   => 'Hemos enviado un código de verificación de 6 dígitos a ' . $user['email'] . '. Introdúcelo abajo para crear tu contraseña.',
            ];
            if (isLocalhostEnv()) {
                $resp['local_demo_code'] = $code;
                $resp['message'] = 'Código generado para ' . $user['email'] . ' (en entorno local se muestra abajo para pruebas).';
            }
            respond($resp);

        case 'set_password':
            if ($method !== 'POST') {
                respond(['ok' => false, 'error' => 'Método no permitido.'], 405);
            }
            $body = getJsonBody();
            $email = strtolower(cleanText($body['email'] ?? '', 160));
            $code = trim((string) ($body['code'] ?? ''));
            $newPassword = (string) ($body['password'] ?? '');

            if (!filter_var($email, FILTER_VALIDATE_EMAIL)) {
                respond(['ok' => false, 'error' => 'Correo electrónico no válido.'], 422);
            }
            if (!preg_match('/^\d{6}$/', $code)) {
                respond(['ok' => false, 'error' => 'El código de verificación debe tener 6 dígitos.'], 422);
            }
            if (strlen($newPassword) < 6) {
                respond(['ok' => false, 'error' => 'La contraseña debe tener al menos 6 caracteres.'], 422);
            }

            $uStmt = $pdo->prepare('SELECT id, is_active, privacy_accepted_at FROM users WHERE email = ?');
            $uStmt->execute([$email]);
            $user = $uStmt->fetch();
            if (!$user) {
                respond(['ok' => false, 'error' => 'Usuario no encontrado.'], 404);
            }
            if ((int) $user['is_active'] === 0) {
                respond(['ok' => false, 'error' => 'Esta cuenta está suspendida. Contacta con Millán Chiclana.'], 403);
            }

            $privacyAccepted = !empty($body['privacy_accepted']);
            if (empty($user['privacy_accepted_at']) && !$privacyAccepted) {
                respond(['ok' => false, 'error' => 'Debes aceptar la Política de Privacidad (RGPD) para activar tu acceso al portal.'], 422);
            }

            $tStmt = $pdo->prepare(
                'SELECT * FROM password_tokens WHERE user_id = ? AND used = 0 ORDER BY id DESC LIMIT 1'
            );
            $tStmt->execute([(int) $user['id']]);
            $tokenRow = $tStmt->fetch();

            if (!$tokenRow || strtotime($tokenRow['expires_at']) < time()) {
                respond(['ok' => false, 'error' => 'El código es incorrecto o ha caducado. Solicita uno nuevo.'], 422);
            }

            if (!password_verify($code, $tokenRow['code_hash'])) {
                $tries = ((int) ($tokenRow['failed_attempts'] ?? 0)) + 1;
                if ($tries >= 5) {
                    $pdo->prepare('UPDATE password_tokens SET failed_attempts = ?, used = 1 WHERE id = ?')
                        ->execute([$tries, (int) $tokenRow['id']]);
                    respond(['ok' => false, 'error' => 'Demasiados códigos incorrectos. El código ha sido invalidado por seguridad; solicita uno nuevo.'], 429);
                }
                $pdo->prepare('UPDATE password_tokens SET failed_attempts = ? WHERE id = ?')
                    ->execute([$tries, (int) $tokenRow['id']]);
                $rem = 5 - $tries;
                respond(['ok' => false, 'error' => "El código es incorrecto. Te quedan {$rem} " . ($rem === 1 ? 'intento' : 'intentos') . '.'], 422);
            }

            $pdo->prepare('UPDATE password_tokens SET used = 1 WHERE id = ?')->execute([(int) $tokenRow['id']]);
            $privacyTs = !empty($user['privacy_accepted_at']) ? $user['privacy_accepted_at'] : date('Y-m-d H:i:s');
            $pdo->prepare("UPDATE users SET password_hash = ?, password_set = 1, failed_login_attempts = 0, locked_until = '', privacy_accepted_at = ? WHERE id = ?")
                ->execute([password_hash($newPassword, PASSWORD_DEFAULT), $privacyTs, (int) $user['id']]);

            session_regenerate_id(true);
            $_SESSION['portal_user_id'] = (int) $user['id'];
            $_SESSION['portal_csrf_token'] = bin2hex(random_bytes(32));
            $authed = getAuthenticatedUser($pdo);
            applySessionCookiePolicy((string) ($authed['session_timeout'] ?? '1w'));
            logActivity($pdo, $authed, 'Contraseña activada', 'Aceptó RGPD y configuró su contraseña');

            respond([
                'ok'         => true,
                'user'       => $authed,
                'csrf_token' => getCsrfToken(),
                'message'    => '¡Contraseña configurada correctamente! Bienvenido a tu Área de Cliente.',
            ]);

        case 'logout':
            $_SESSION = [];
            if (ini_get('session.use_cookies')) {
                $params = session_get_cookie_params();
                setcookie(session_name(), '', time() - 42000, $params['path'], $params['domain'], $params['secure'], $params['httponly']);
            }
            session_destroy();
            respond(['ok' => true, 'message' => 'Sesión cerrada correctamente.']);

        case 'profile':
            if ($method !== 'POST') {
                respond(['ok' => false, 'error' => 'Método no permitido.'], 405);
            }
            $user = requireAuth($pdo);
            $body = getJsonBody();

            $name = cleanText($body['name'] ?? $user['name'], 140);
            // El cliente NO puede modificar su propio CIF/DNI (dato fiscal único e inmutable)
            $cif = ($user['role'] === 'cliente') ? (string) $user['cif'] : normalizeCifDni($body['cif'] ?? $user['cif']);
            $addr = parseAddressFields($body);
            $phone = cleanText($body['phone'] ?? '', 30);
            $email = strtolower(cleanText($body['email'] ?? $user['email'], 160));
            $emailNotif = !empty($body['email_notifications']) ? 1 : 0;
            $emailDirectLink = array_key_exists('email_direct_link', $body)
                ? (!empty($body['email_direct_link']) ? 1 : 0)
                : (!empty($user['email_direct_link']) ? 1 : 0);
            $sessionTimeout = cleanText($body['session_timeout'] ?? $user['session_timeout'] ?? '1w', 20);
            if (!in_array($sessionTimeout, SESSION_TIMEOUTS, true)) {
                $sessionTimeout = '1w';
            }
            $theme = ($body['theme'] ?? $user['theme'] ?? 'light') === 'dark' ? 'dark' : 'light';
            $newPass = (string) ($body['new_password'] ?? '');

            if (mb_strlen($name) < 2) {
                respond(['ok' => false, 'error' => 'La razón social o nombre y apellidos es obligatoria.'], 422);
            }
            if ($user['role'] !== 'cliente' && !isValidSpanishCifDni($cif)) {
                respond(['ok' => false, 'error' => 'Introduce un CIF, DNI o NIE español válido (ej. 12345678A o B12345678).'], 422);
            }
            if (!filter_var($email, FILTER_VALIDATE_EMAIL)) {
                respond(['ok' => false, 'error' => 'Introduce un correo electrónico válido.'], 422);
            }

            if ($email !== strtolower((string) $user['email'])) {
                $dupEmail = $pdo->prepare('SELECT id FROM users WHERE email = ? AND id != ?');
                $dupEmail->execute([$email, (int) $user['id']]);
                if ($dupEmail->fetch()) {
                    respond(['ok' => false, 'error' => "El correo electrónico {$email} ya está registrado en otra cuenta."], 409);
                }
            }

            if ($newPass !== '') {
                if (strlen($newPass) < 6) {
                    respond(['ok' => false, 'error' => 'La nueva contraseña debe tener al menos 6 caracteres.'], 422);
                }
                $pdo->prepare('UPDATE users SET name = ?, cif = ?, address = ?, street = ?, postal_code = ?, city = ?, province = ?, country = ?, phone = ?, email = ?, email_notifications = ?, email_direct_link = ?, session_timeout = ?, theme = ?, password_hash = ?, password_set = 1 WHERE id = ?')
                    ->execute([$name, $cif, $addr['address'], $addr['street'], $addr['postal_code'], $addr['city'], $addr['province'], $addr['country'], $phone, $email, $emailNotif, $emailDirectLink, $sessionTimeout, $theme, password_hash($newPass, PASSWORD_DEFAULT), (int) $user['id']]);
            } else {
                $pdo->prepare('UPDATE users SET name = ?, cif = ?, address = ?, street = ?, postal_code = ?, city = ?, province = ?, country = ?, phone = ?, email = ?, email_notifications = ?, email_direct_link = ?, session_timeout = ?, theme = ? WHERE id = ?')
                    ->execute([$name, $cif, $addr['address'], $addr['street'], $addr['postal_code'], $addr['city'], $addr['province'], $addr['country'], $phone, $email, $emailNotif, $emailDirectLink, $sessionTimeout, $theme, (int) $user['id']]);
            }

            if ($email !== strtolower((string) $user['email'])) {
                logActivity($pdo, $user, 'Cambio de correo', "De {$user['email']} a {$email}");
            }

            applySessionCookiePolicy($sessionTimeout);
            respond(['ok' => true, 'user' => getAuthenticatedUser($pdo), 'message' => 'Configuración del perfil actualizada.']);

        case 'change_password':
            if ($method !== 'POST') {
                respond(['ok' => false, 'error' => 'Método no permitido.'], 405);
            }
            $user = requireAuth($pdo);
            $body = getJsonBody();
            $currentPass = (string) ($body['current_password'] ?? '');
            $newPass     = (string) ($body['new_password'] ?? '');
            $confirmPass = (string) ($body['confirm_password'] ?? '');

            if ($currentPass === '') {
                respond(['ok' => false, 'error' => 'Introduce tu contraseña actual.'], 422);
            }
            if (strlen($newPass) < 6) {
                respond(['ok' => false, 'error' => 'La nueva contraseña debe tener al menos 6 caracteres.'], 422);
            }
            if ($newPass !== $confirmPass) {
                respond(['ok' => false, 'error' => 'La nueva contraseña y su confirmación no coinciden.'], 422);
            }
            if ($newPass === $currentPass) {
                respond(['ok' => false, 'error' => 'La nueva contraseña debe ser diferente a la actual.'], 422);
            }

            $uRow = $pdo->prepare('SELECT password_hash FROM users WHERE id = ?');
            $uRow->execute([(int) $user['id']]);
            $hash = (string) $uRow->fetchColumn();

            if ($hash === '' || !password_verify($currentPass, $hash)) {
                respond(['ok' => false, 'error' => 'La contraseña actual no es correcta.'], 422);
            }

            $pdo->prepare('UPDATE users SET password_hash = ?, password_set = 1 WHERE id = ?')
                ->execute([password_hash($newPass, PASSWORD_DEFAULT), (int) $user['id']]);

            logActivity($pdo, $user, 'Cambio de contraseña', 'Contraseña actualizada desde Configuración del perfil');
            respond(['ok' => true, 'message' => 'Contraseña cambiada correctamente.']);

        case 'list_documents':
            $user = requireAuth($pdo);
            $isStaff = isStaffRole($user['role']);
            $isAdmin = ($user['role'] === 'admin');
            if ($isStaff) {
                purgeExpiredTrashDocuments($pdo);
            }

            $where = ["d.deleted_at = ''"];
            $params = [];

            if (!$isStaff) {
                $where[] = 'd.user_id = ?';
                $params[] = (int) $user['id'];
            } else {
                $clientId = (int) ($_GET['client_id'] ?? 0);
                if ($clientId > 0) {
                    $where[] = 'd.user_id = ?';
                    $params[] = $clientId;
                }
            }

            $q = cleanText($_GET['q'] ?? '', 120);
            if ($q !== '') {
                $like = '%' . $q . '%';
                $where[] = '(d.doc_number LIKE ? OR d.title LIKE ? OR d.notes LIKE ? OR u.name LIKE ? OR u.company LIKE ?)';
                array_push($params, $like, $like, $like, $like, $like);
            }

            $docType = cleanText($_GET['doc_type'] ?? '', 40);
            if ($docType === 'all_invoices') {
                $placeholders = implode(',', array_fill(0, count(INVOICE_DOC_TYPES), '?'));
                $where[] = "d.doc_type IN ({$placeholders})";
                array_push($params, ...INVOICE_DOC_TYPES);
            } elseif ($docType !== '' && $docType !== 'all') {
                $where[] = 'd.doc_type = ?';
                $params[] = $docType;
            }

            $year = cleanText($_GET['year'] ?? '', 10);
            if ($year !== '' && $year !== 'all' && preg_match('/^\d{4}$/', $year)) {
                $where[] = "strftime('%Y', d.doc_date) = ?";
                $params[] = $year;
            }

            $month = cleanText($_GET['month'] ?? '', 10);
            if ($month !== '' && $month !== 'all' && preg_match('/^\d{2}$/', $month)) {
                $where[] = "strftime('%m', d.doc_date) = ?";
                $params[] = $month;
            }

            $sede = cleanText($_GET['sede'] ?? '', 60);
            if ($sede !== '' && $sede !== 'all') {
                $where[] = 'd.sede = ?';
                $params[] = $sede;
            }

            $status = cleanText($_GET['status'] ?? '', 40);
            if ($status !== '' && $status !== 'all') {
                $where[] = 'd.status = ?';
                $params[] = $status;
            }

            $sql = 'SELECT d.*, u.name AS client_name, u.company AS client_company, u.email AS client_email, u.cif AS client_cif
                    FROM documents d
                    JOIN users u ON u.id = d.user_id';
            if ($where) {
                $sql .= ' WHERE ' . implode(' AND ', $where);
            }
            $sql .= ' ORDER BY d.doc_date DESC, d.id DESC';

            $stmt = $pdo->prepare($sql);
            $stmt->execute($params);
            $documents = $stmt->fetchAll();
            if (!$isStaff) {
                foreach ($documents as &$docRow) {
                    unset($docRow['internal_notes']);
                }
                unset($docRow);
            }

            // Años disponibles y KPIs sobre el conjunto del usuario (o global si staff)
            $baseSql = $isStaff
                ? "SELECT doc_type, status, amount, is_seen_by_client, strftime('%Y', doc_date) AS yr FROM documents WHERE deleted_at = ''"
                : "SELECT doc_type, status, amount, is_seen_by_client, strftime('%Y', doc_date) AS yr FROM documents WHERE deleted_at = '' AND user_id = ?";
            $baseStmt = $pdo->prepare($baseSql);
            $baseStmt->execute($isStaff ? [] : [(int) $user['id']]);
            $allRows = $baseStmt->fetchAll();

            $yearsMap = [];
            $stats = [
                'total'                  => count($allRows),
                'facturas'               => 0,
                'presupuestos'           => 0,
                'albaranes'              => 0,
                'unseen'                 => 0,
                'total_euros'            => 0.0,
                'pending_invoices_euros' => 0.0,
                'pending_invoices_count' => 0,
            ];
            foreach ($allRows as $r) {
                if (!empty($r['yr'])) {
                    $yearsMap[$r['yr']] = true;
                }
                if (in_array($r['doc_type'], INVOICE_DOC_TYPES, true)) {
                    $stats['facturas']++;
                    if (in_array($r['doc_type'], PAYABLE_INVOICE_TYPES, true) && $r['status'] === 'Pendiente') {
                        $stats['pending_invoices_count']++;
                        $stats['pending_invoices_euros'] += (float) $r['amount'];
                    }
                } elseif ($r['doc_type'] === 'Presupuesto') {
                    $stats['presupuestos']++;
                } elseif ($r['doc_type'] === 'Albarán') {
                    $stats['albaranes']++;
                }
                if ((int) $r['is_seen_by_client'] === 0) {
                    $stats['unseen']++;
                }
                $stats['total_euros'] += (float) $r['amount'];
            }
            $years = array_keys($yearsMap);
            rsort($years);
            $stats['total_euros'] = round($stats['total_euros'], 2);
            $stats['pending_invoices_euros'] = round($stats['pending_invoices_euros'], 2);

            $adminSummary = null;
            if ($isStaff) {
                $adminSummary = [
                    'open_inquiries'  => (int) $pdo->query("SELECT COUNT(*) FROM document_inquiries WHERE status != 'Respondida'")->fetchColumn(),
                    'pending_quotes'  => (int) $pdo->query("SELECT COUNT(*) FROM documents WHERE deleted_at = '' AND doc_type = 'Presupuesto' AND status IN ('Pendiente', 'En revisión')")->fetchColumn(),
                    'pending_clients' => (int) $pdo->query("SELECT COUNT(*) FROM users WHERE role = 'cliente' AND password_set = 0 AND is_active = 1")->fetchColumn(),
                    'pending_invoices'=> $stats['pending_invoices_count'],
                    'trash_count'     => (int) $pdo->query("SELECT COUNT(*) FROM documents WHERE deleted_at != ''")->fetchColumn(),
                ];
            }

            $settings = getPortalSettings($pdo);
            respond([
                'ok'            => true,
                'documents'     => $documents,
                'years'         => $years,
                'stats'         => $stats,
                'admin_summary' => $adminSummary,
                'bank_info'     => [
                    'holder' => $settings['bank_holder'],
                    'iban'   => $settings['bank_iban'],
                ],
                'global_banner' => [
                    'enabled' => ($settings['global_banner_enabled'] === '1' && trim($settings['global_banner_text']) !== ''),
                    'text'    => $settings['global_banner_text'],
                    'style'   => $settings['global_banner_style'],
                ],
            ]);

        case 'download':
            $user = requireAuth($pdo);
            $id = (int) ($_GET['id'] ?? 0);
            $inline = !empty($_GET['inline']);

            $stmt = $pdo->prepare('SELECT * FROM documents WHERE id = ?');
            $stmt->execute([$id]);
            $doc = $stmt->fetch();

            if (!$doc || (!empty($doc['deleted_at']) && $user['role'] !== 'admin')) {
                http_response_code(404);
                echo 'Documento no encontrado.';
                exit;
            }
            if (!isStaffRole($user['role']) && (int) $doc['user_id'] !== (int) $user['id']) {
                http_response_code(403);
                echo 'No autorizado.';
                exit;
            }

            // Marcar como visto por el cliente (con fecha/hora) y leer su notificación asociada
            if (!isStaffRole($user['role'])) {
                if ((int) $doc['is_seen_by_client'] === 0) {
                    $pdo->prepare("UPDATE documents SET is_seen_by_client = 1, first_seen_at = datetime('now') WHERE id = ?")->execute([$id]);
                    $pdo->prepare('UPDATE notifications SET is_read = 1 WHERE user_id = ? AND document_id = ?')
                        ->execute([(int) $user['id'], $id]);
                }
                logActivity($pdo, $user, $inline ? 'Visor PDF' : 'Descarga PDF', "{$doc['doc_type']} {$doc['doc_number']}");
            }

            $filePath = pdfStorageDir() . '/' . basename($doc['file_name']);
            if (!is_file($filePath)) {
                http_response_code(404);
                echo 'Archivo PDF no disponible en el servidor.';
                exit;
            }

            $disposition = $inline ? 'inline' : 'attachment';
            $downloadName = preg_replace('/[^A-Za-z0-9._-]/', '_', $doc['original_name'] ?: ($doc['doc_number'] . '.pdf'));
            $downloadName = str_replace(["\r", "\n", '"'], '', $downloadName ?: 'documento.pdf');
            header('Content-Type: application/pdf');
            header('Content-Disposition: ' . $disposition . '; filename="' . $downloadName . '"');
            header('Content-Length: ' . filesize($filePath));
            header('Cache-Control: private, max-age=0, must-revalidate');
            header('X-Content-Type-Options: nosniff');
            header('X-Frame-Options: SAMEORIGIN');
            readfile($filePath);
            exit;

        case 'download_zip':
            $user = requireAuth($pdo);
            $isStaff = isStaffRole($user['role']);

            $where = ["d.deleted_at = ''"];
            $params = [];

            if (!$isStaff) {
                $where[] = 'd.user_id = ?';
                $params[] = (int) $user['id'];
            } else {
                $clientId = (int) ($_GET['client_id'] ?? 0);
                if ($clientId > 0) {
                    $where[] = 'd.user_id = ?';
                    $params[] = $clientId;
                }
            }

            $year = cleanText($_GET['year'] ?? 'all', 10);
            if ($year !== '' && $year !== 'all' && preg_match('/^\d{4}$/', $year)) {
                $where[] = "strftime('%Y', d.doc_date) = ?";
                $params[] = $year;
            } else {
                $year = 'todos';
            }

            $quarter = cleanText($_GET['quarter'] ?? 'all', 10);
            $quarterMonths = [
                '1' => ['01', '02', '03'],
                '2' => ['04', '05', '06'],
                '3' => ['07', '08', '09'],
                '4' => ['10', '11', '12'],
            ];
            if (isset($quarterMonths[$quarter])) {
                $ms = $quarterMonths[$quarter];
                $where[] = "strftime('%m', d.doc_date) IN (?, ?, ?)";
                array_push($params, $ms[0], $ms[1], $ms[2]);
                $periodSlug = "T{$quarter}";
            } else {
                $periodSlug = 'completo';
            }

            $docType = cleanText($_GET['doc_type'] ?? 'all_invoices', 40);
            if ($docType === 'all_invoices') {
                $placeholders = implode(',', array_fill(0, count(INVOICE_DOC_TYPES), '?'));
                $where[] = "d.doc_type IN ({$placeholders})";
                array_push($params, ...INVOICE_DOC_TYPES);
            } elseif ($docType !== '' && $docType !== 'all' && in_array($docType, DOC_TYPES, true)) {
                $where[] = 'd.doc_type = ?';
                $params[] = $docType;
            }

            $sql = 'SELECT d.*, u.name AS client_name, u.cif AS client_cif
                    FROM documents d
                    JOIN users u ON u.id = d.user_id';
            if ($where) {
                $sql .= ' WHERE ' . implode(' AND ', $where);
            }
            $sql .= ' ORDER BY d.doc_date ASC, d.id ASC';

            $stmt = $pdo->prepare($sql);
            $stmt->execute($params);
            $docs = $stmt->fetchAll();

            if (!empty($_GET['check'])) {
                respond(['ok' => true, 'count' => count($docs)]);
            }

            if (count($docs) === 0) {
                respond(['ok' => false, 'error' => 'No hay documentos en el periodo seleccionado para generar el ZIP.'], 404);
            }

            if (!class_exists('ZipArchive')) {
                respond(['ok' => false, 'error' => 'La extensión ZIP no está disponible en este servidor PHP.'], 500);
            }

            $tmpZip = tempnam(sys_get_temp_dir(), 'millan_zip_');
            $zip = new ZipArchive();
            if ($zip->open($tmpZip, ZipArchive::OVERWRITE) !== true) {
                @unlink($tmpZip);
                respond(['ok' => false, 'error' => 'No se pudo crear el archivo ZIP.'], 500);
            }

            // Construir resumen CSV para gestoría (UTF-8 con BOM compatible con Excel)
            $csvLines = ["\xEF\xBB\xBFNº Documento;Tipo;Fecha;Concepto;Sede;Estado;Importe (€);Cliente;CIF/DNI"];
            $pdfDir = pdfStorageDir();
            $usedNames = [];

            foreach ($docs as $d) {
                $folder = match ($d['doc_type']) {
                    'Factura'               => 'Facturas',
                    'Factura Proforma'      => 'Facturas_Proforma',
                    'Factura Rectificativa' => 'Facturas_Rectificativas',
                    'Factura Simplificada'  => 'Facturas_Simplificadas',
                    'Presupuesto'           => 'Presupuestos',
                    'Albarán'               => 'Albaranes',
                    'Pedido'                => 'Pedidos',
                    'Nota de Abono'         => 'Notas_de_Abono',
                    default                 => 'Otros_Documentos',
                };
                $basePdf = preg_replace('/[^A-Za-z0-9._-]/', '_', $d['original_name'] ?: ($d['doc_number'] . '.pdf'));
                $entryPath = $folder . '/' . $basePdf;
                if (isset($usedNames[$entryPath])) {
                    $entryPath = $folder . '/' . $d['id'] . '_' . $basePdf;
                }
                $usedNames[$entryPath] = true;

                $fullPath = $pdfDir . '/' . basename($d['file_name']);
                if (is_file($fullPath)) {
                    $zip->addFile($fullPath, $entryPath);
                }

                $csvRow = [
                    $d['doc_number'],
                    $d['doc_type'],
                    $d['doc_date'],
                    str_replace([';', "\r", "\n"], [',', ' ', ' '], $d['title']),
                    $d['sede'],
                    $d['status'],
                    number_format((float) $d['amount'], 2, ',', ''),
                    str_replace([';', "\r", "\n"], [',', ' ', ' '], $d['client_name']),
                    $d['client_cif'] ?? '',
                ];
                $csvLines[] = implode(';', $csvRow);
            }

            $zip->addFromString('resumen_gestoria.csv', implode("\r\n", $csvLines) . "\r\n");
            $zip->close();

            $zipFileName = "MillanChiclana_{$year}_{$periodSlug}.zip";
            header('Content-Type: application/zip');
            header('Content-Disposition: attachment; filename="' . $zipFileName . '"');
            header('Content-Length: ' . filesize($tmpZip));
            header('Cache-Control: private, max-age=0, must-revalidate');
            readfile($tmpZip);
            @unlink($tmpZip);
            exit;

        case 'notifications':
            $user = requireAuth($pdo);
            $stmt = $pdo->prepare(
                'SELECT n.*, d.doc_number, d.doc_type
                 FROM notifications n
                 LEFT JOIN documents d ON d.id = n.document_id
                 WHERE n.user_id = ?
                 ORDER BY n.created_at DESC, n.id DESC
                 LIMIT 30'
            );
            $stmt->execute([(int) $user['id']]);
            $items = $stmt->fetchAll();
            $unread = 0;
            foreach ($items as $it) {
                if ((int) $it['is_read'] === 0) {
                    $unread++;
                }
            }
            respond(['ok' => true, 'notifications' => $items, 'unread_count' => $unread]);

        case 'mark_notifications_read':
            if ($method !== 'POST') {
                respond(['ok' => false, 'error' => 'Método no permitido.'], 405);
            }
            $user = requireAuth($pdo);
            $body = getJsonBody();
            $notifId = (int) ($body['id'] ?? 0);
            if ($notifId > 0) {
                $pdo->prepare('UPDATE notifications SET is_read = 1 WHERE id = ? AND user_id = ?')
                    ->execute([$notifId, (int) $user['id']]);
            } else {
                $pdo->prepare('UPDATE notifications SET is_read = 1 WHERE user_id = ?')
                    ->execute([(int) $user['id']]);
            }
            respond(['ok' => true]);

        case 'accept_quote':
            if ($method !== 'POST') {
                respond(['ok' => false, 'error' => 'Método no permitido.'], 405);
            }
            $user = requireAuth($pdo);
            $body = getJsonBody();
            $docId = (int) ($body['document_id'] ?? 0);

            $stmt = $pdo->prepare("SELECT * FROM documents WHERE id = ? AND deleted_at = ''");
            $stmt->execute([$docId]);
            $doc = $stmt->fetch();
            if (!$doc || ($user['role'] !== 'admin' && (int) $doc['user_id'] !== (int) $user['id'])) {
                respond(['ok' => false, 'error' => 'Presupuesto no encontrado.'], 404);
            }
            if ($doc['doc_type'] !== 'Presupuesto') {
                respond(['ok' => false, 'error' => 'Solo los presupuestos pueden aceptarse desde el portal.'], 422);
            }
            if (!isStaffRole($user['role']) && (int) ($doc['is_seen_by_client'] ?? 0) === 0) {
                respond(['ok' => false, 'error' => 'Debes visualizar el presupuesto en PDF antes de poder aceptarlo.'], 422);
            }

            $pdo->prepare("UPDATE documents SET status = 'Aceptado', client_accepted_at = datetime('now'), is_seen_by_client = 1, updated_at = datetime('now') WHERE id = ?")
                ->execute([$docId]);

            // Notificar a todo el staff (admin y empleados) en su campana
            $admins = $pdo->query("SELECT id FROM users WHERE role IN ('admin', 'empleado')")->fetchAll();
            $insNotif = $pdo->prepare('INSERT INTO notifications (user_id, document_id, title, message, is_read) VALUES (?, ?, ?, ?, 0)');
            foreach ($admins as $adm) {
                $insNotif->execute([
                    (int) $adm['id'],
                    $docId,
                    'Presupuesto aceptado: ' . $doc['doc_number'],
                    $user['name'] . ' ha aceptado el presupuesto "' . $doc['title'] . '".',
                ]);
            }
            logActivity($pdo, $user, 'Presupuesto aceptado', "{$doc['doc_number']} — {$doc['title']}");

            sendPortalEmail(
                PORTAL_ADMIN_EMAIL,
                'Presupuesto aceptado en Portal de Clientes: ' . $doc['doc_number'],
                "El cliente {$user['name']} ({$user['email']}) ha aceptado el presupuesto {$doc['doc_number']} — {$doc['title']}."
            );

            respond(['ok' => true, 'message' => 'Presupuesto ' . $doc['doc_number'] . ' aceptado correctamente. El equipo de Millán ha sido notificado.']);

        case 'reject_quote':
            if ($method !== 'POST') {
                respond(['ok' => false, 'error' => 'Método no permitido.'], 405);
            }
            $user = requireAuth($pdo);
            $body = getJsonBody();
            $docId = (int) ($body['document_id'] ?? 0);
            $mode = cleanText($body['mode'] ?? 'rechazar', 20);
            $reason = cleanText($body['reason'] ?? '', 1200);

            if (mb_strlen($reason) < 5) {
                respond(['ok' => false, 'error' => 'Indica el motivo o los cambios solicitados (mínimo 5 caracteres).'], 422);
            }

            $stmt = $pdo->prepare("SELECT * FROM documents WHERE id = ? AND deleted_at = ''");
            $stmt->execute([$docId]);
            $doc = $stmt->fetch();
            if (!$doc || ($user['role'] !== 'admin' && (int) $doc['user_id'] !== (int) $user['id'])) {
                respond(['ok' => false, 'error' => 'Presupuesto no encontrado.'], 404);
            }
            if ($doc['doc_type'] !== 'Presupuesto') {
                respond(['ok' => false, 'error' => 'Esta acción solo está disponible para presupuestos.'], 422);
            }
            if (!isStaffRole($user['role']) && (int) ($doc['is_seen_by_client'] ?? 0) === 0) {
                respond(['ok' => false, 'error' => 'Debes visualizar el presupuesto en PDF antes de poder rechazarlo o solicitar cambios.'], 422);
            }

            $isModify = ($mode === 'modificar');
            $newStatus = $isModify ? 'En revisión' : 'Rechazado';
            $prefix = $isModify ? '[Solicitud de modificación] ' : '[Presupuesto rechazado] ';

            $pdo->prepare("UPDATE documents SET status = ?, is_seen_by_client = 1, updated_at = datetime('now') WHERE id = ?")
                ->execute([$newStatus, $docId]);

            $pdo->prepare('INSERT INTO document_inquiries (document_id, user_id, message) VALUES (?, ?, ?)')
                ->execute([$docId, (int) $user['id'], $prefix . $reason]);

            $admins = $pdo->query("SELECT id FROM users WHERE role = 'admin'")->fetchAll();
            $insNotif = $pdo->prepare('INSERT INTO notifications (user_id, document_id, title, message, is_read) VALUES (?, ?, ?, ?, 0)');
            $notifTitle = ($isModify ? 'Modificación solicitada: ' : 'Presupuesto rechazado: ') . $doc['doc_number'];
            foreach ($admins as $adm) {
                $insNotif->execute([
                    (int) $adm['id'],
                    $docId,
                    $notifTitle,
                    $user['name'] . ': ' . cleanText($reason, 160),
                ]);
            }

            sendPortalEmail(
                PORTAL_ADMIN_EMAIL,
                $notifTitle . ' — Portal de Clientes',
                "Cliente: {$user['name']} ({$user['email']})\nPresupuesto: {$doc['doc_number']} — {$doc['title']}\nNuevo estado: {$newStatus}\n\nMotivo / Cambios:\n{$reason}"
            );

            $okMsg = $isModify
                ? "Solicitud de modificación enviada para {$doc['doc_number']}. El presupuesto pasa a estado 'En revisión'."
                : "Presupuesto {$doc['doc_number']} marcado como rechazado. Hemos registrado tu motivo.";
            respond(['ok' => true, 'message' => $okMsg]);

        case 'send_inquiry':
            if ($method !== 'POST') {
                respond(['ok' => false, 'error' => 'Método no permitido.'], 405);
            }
            $user = requireAuth($pdo);
            $body = getJsonBody();
            $docId = (int) ($body['document_id'] ?? 0);
            $message = cleanText($body['message'] ?? '', 1200);

            if (mb_strlen($message) < 5) {
                respond(['ok' => false, 'error' => 'Escribe tu consulta (mínimo 5 caracteres).'], 422);
            }

            $stmt = $pdo->prepare("SELECT * FROM documents WHERE id = ? AND deleted_at = ''");
            $stmt->execute([$docId]);
            $doc = $stmt->fetch();
            if (!$doc || ($user['role'] !== 'admin' && (int) $doc['user_id'] !== (int) $user['id'])) {
                respond(['ok' => false, 'error' => 'Documento no encontrado.'], 404);
            }

            $pdo->prepare('INSERT INTO document_inquiries (document_id, user_id, message) VALUES (?, ?, ?)')
                ->execute([$docId, (int) $user['id'], $message]);

            $staffMembers = $pdo->query("SELECT id FROM users WHERE role IN ('admin', 'empleado') AND is_active = 1")->fetchAll();
            $insNotif = $pdo->prepare('INSERT INTO notifications (user_id, document_id, title, message, is_read) VALUES (?, ?, ?, ?, 0)');
            foreach ($staffMembers as $stf) {
                $insNotif->execute([
                    (int) $stf['id'],
                    $docId,
                    'Consulta sobre ' . $doc['doc_number'],
                    $user['name'] . ': ' . cleanText($message, 160),
                ]);
            }

            $settings = getPortalSettings($pdo);
            sendPortalEmail(
                $settings['contact_email'] ?: PORTAL_ADMIN_EMAIL,
                'Consulta de cliente sobre ' . $doc['doc_number'],
                "Cliente: {$user['name']} ({$user['email']})\nDocumento: {$doc['doc_number']} — {$doc['title']}\n\nConsulta:\n{$message}",
                $pdo
            );

            respond(['ok' => true, 'message' => 'Consulta enviada al equipo de Millán Chiclana. Te responderemos lo antes posible.']);

        case 'my_inquiries':
            $user = requireAuth($pdo);
            $stmt = $pdo->prepare("
                SELECT i.*, d.doc_number, d.doc_type, d.title AS doc_title
                FROM document_inquiries i
                JOIN documents d ON d.id = i.document_id
                WHERE i.user_id = ?
                ORDER BY i.created_at DESC, i.id DESC
                LIMIT 50
            ");
            $stmt->execute([(int) $user['id']]);
            respond(['ok' => true, 'inquiries' => $stmt->fetchAll()]);

        // ====================================================================
        // ENDPOINTS DE STAFF (ADMIN Y EMPLEADO) Y EXCLUSIVOS DE ADMINISTRADOR
        // ====================================================================
        case 'admin_list_clients':
            requireStaff($pdo);
            $stmt = $pdo->query("
                SELECT u.id, u.name, u.client_code, u.cif, u.address, u.street, u.postal_code, u.city, u.province, u.country,
                       u.phone, u.email, u.client_type, u.is_active, u.internal_notes,
                       u.email_notifications, u.password_set, u.privacy_accepted_at, u.created_at,
                       COUNT(d.id) AS doc_count
                FROM users u
                LEFT JOIN documents d ON d.user_id = u.id AND d.deleted_at = ''
                WHERE u.role = 'cliente'
                GROUP BY u.id
                ORDER BY u.name ASC
            ");
            respond(['ok' => true, 'clients' => $stmt->fetchAll()]);

        case 'admin_create_client':
            if ($method !== 'POST') {
                respond(['ok' => false, 'error' => 'Método no permitido.'], 405);
            }
            $staffActor = requireStaff($pdo);
            $body = getJsonBody();
            $name = cleanText($body['name'] ?? '', 140);
            $clientCode = cleanText($body['client_code'] ?? '', 30);
            $cif = normalizeCifDni($body['cif'] ?? '');
            $addr = parseAddressFields($body);
            $phone = cleanText($body['phone'] ?? '', 30);
            $email = strtolower(cleanText($body['email'] ?? '', 160));
            $internalNotes = cleanText($body['internal_notes'] ?? '', 1500);
            $clientType = cleanText($body['client_type'] ?? 'Profesional', 30);
            if (!in_array($clientType, CLIENT_TYPES, true)) {
                $clientType = 'Profesional';
            }

            if (mb_strlen($name) < 2) {
                respond(['ok' => false, 'error' => 'La razón social o nombre y apellidos es obligatoria.'], 422);
            }
            if (!isValidSpanishCifDni($cif)) {
                respond(['ok' => false, 'error' => 'Introduce un CIF, DNI o NIE español válido (ej. 75741452Z o B72232101).'], 422);
            }
            if (!filter_var($email, FILTER_VALIDATE_EMAIL)) {
                respond(['ok' => false, 'error' => 'El correo electrónico es obligatorio y debe ser válido.'], 422);
            }

            $dupEmail = $pdo->prepare('SELECT id, name FROM users WHERE email = ?');
            $dupEmail->execute([$email]);
            if ($foundEmail = $dupEmail->fetch()) {
                respond(['ok' => false, 'error' => "Ya existe un usuario registrado con el correo {$email} ({$foundEmail['name']}). No se permiten duplicados."], 409);
            }

            $dupCif = $pdo->prepare("SELECT id, name FROM users WHERE cif = ? AND role = 'cliente'");
            $dupCif->execute([$cif]);
            if ($foundCif = $dupCif->fetch()) {
                respond(['ok' => false, 'error' => "Ya existe un cliente registrado con el CIF/DNI {$cif} ({$foundCif['name']}). No se pueden crear dos empresas ni personas físicas con el mismo CIF/DNI."], 409);
            }

            $pdo->prepare('
                INSERT INTO users (name, company, client_code, cif, address, street, postal_code, city, province, country, phone, email, client_type, internal_notes, password_hash, role, email_notifications, password_set)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, "", "cliente", 1, 0)
            ')->execute([$name, $name, $clientCode, $cif, $addr['address'], $addr['street'], $addr['postal_code'], $addr['city'], $addr['province'], $addr['country'], $phone, $email, $clientType, $internalNotes]);
            $newClientId = (int) $pdo->lastInsertId();

            logActivity($pdo, $staffActor, 'Cliente creado', "{$name} ({$cif} · {$email})");
            respond(['ok' => true, 'id' => $newClientId, 'message' => "Cliente \"{$name}\" creado correctamente (deberá solicitar su contraseña)."], 201);

        case 'admin_update_client':
            if ($method !== 'POST') {
                respond(['ok' => false, 'error' => 'Método no permitido.'], 405);
            }
            requireStaff($pdo);
            $body = getJsonBody();
            $cid = (int) ($body['id'] ?? 0);
            $name = cleanText($body['name'] ?? '', 140);
            $clientCode = cleanText($body['client_code'] ?? '', 30);
            $cif = normalizeCifDni($body['cif'] ?? '');
            $addr = parseAddressFields($body);
            $phone = cleanText($body['phone'] ?? '', 30);
            $email = strtolower(cleanText($body['email'] ?? '', 160));
            $internalNotes = cleanText($body['internal_notes'] ?? '', 1500);
            $clientType = cleanText($body['client_type'] ?? 'Profesional', 30);
            if (!in_array($clientType, CLIENT_TYPES, true)) {
                $clientType = 'Profesional';
            }

            if ($cid <= 0) {
                respond(['ok' => false, 'error' => 'Cliente no válido.'], 422);
            }
            if (mb_strlen($name) < 2) {
                respond(['ok' => false, 'error' => 'La razón social o nombre y apellidos es obligatoria.'], 422);
            }
            if (!isValidSpanishCifDni($cif)) {
                respond(['ok' => false, 'error' => 'Introduce un CIF, DNI o NIE español válido (sin espacios, ej. 75741452Z o B72232101).'], 422);
            }
            if (!filter_var($email, FILTER_VALIDATE_EMAIL)) {
                respond(['ok' => false, 'error' => 'El correo electrónico es obligatorio y debe ser válido.'], 422);
            }

            $dup = $pdo->prepare('SELECT id, name FROM users WHERE email = ? AND id != ?');
            $dup->execute([$email, $cid]);
            if ($dupEmailRow = $dup->fetch()) {
                respond(['ok' => false, 'error' => "Ya existe otro usuario con el correo {$email} ({$dupEmailRow['name']}). No se permiten duplicados."], 409);
            }

            $dupCif = $pdo->prepare("SELECT id, name FROM users WHERE cif = ? AND id != ? AND role = 'cliente'");
            $dupCif->execute([$cif, $cid]);
            if ($dupCifRow = $dupCif->fetch()) {
                respond(['ok' => false, 'error' => "Ya existe otro cliente con el CIF/DNI {$cif} ({$dupCifRow['name']}). No se permiten duplicados."], 409);
            }

            $pdo->prepare("UPDATE users SET name = ?, client_code = ?, cif = ?, address = ?, street = ?, postal_code = ?, city = ?, province = ?, country = ?, phone = ?, email = ?, client_type = ?, internal_notes = ? WHERE id = ? AND role = 'cliente'")
                ->execute([$name, $clientCode, $cif, $addr['address'], $addr['street'], $addr['postal_code'], $addr['city'], $addr['province'], $addr['country'], $phone, $email, $clientType, $internalNotes, $cid]);
            respond(['ok' => true, 'message' => 'Datos del cliente actualizados correctamente.']);

        case 'admin_toggle_client':
            if ($method !== 'POST') {
                respond(['ok' => false, 'error' => 'Método no permitido.'], 405);
            }
            requireAdmin($pdo);
            $body = getJsonBody();
            $cid = (int) ($body['id'] ?? 0);
            $active = !empty($body['is_active']) ? 1 : 0;
            $pdo->prepare("UPDATE users SET is_active = ? WHERE id = ? AND role = 'cliente'")->execute([$active, $cid]);
            respond([
                'ok'      => true,
                'message' => $active ? 'Acceso del cliente reactivado.' : 'Acceso del cliente suspendido (sus documentos se conservan).',
            ]);

        case 'admin_delete_client':
            if ($method !== 'POST') {
                respond(['ok' => false, 'error' => 'Método no permitido.'], 405);
            }
            requireAdmin($pdo);
            $body = getJsonBody();
            $cid = (int) ($body['id'] ?? 0);
            $cStmt = $pdo->prepare("SELECT id, name FROM users WHERE id = ? AND role = 'cliente'");
            $cStmt->execute([$cid]);
            $client = $cStmt->fetch();
            if (!$client) {
                respond(['ok' => false, 'error' => 'Cliente no encontrado.'], 404);
            }

            // Eliminar archivos PDF asociados al cliente antes de borrar el registro
            $docsStmt = $pdo->prepare('SELECT file_name FROM documents WHERE user_id = ?');
            $docsStmt->execute([$cid]);
            $pdfDir = pdfStorageDir();
            foreach ($docsStmt->fetchAll() as $docRow) {
                $path = $pdfDir . '/' . basename($docRow['file_name']);
                if (is_file($path)) {
                    @unlink($path);
                }
            }

            $pdo->prepare("DELETE FROM users WHERE id = ? AND role = 'cliente'")->execute([$cid]);
            respond(['ok' => true, 'message' => "Cliente \"{$client['name']}\" eliminado correctamente."]);

        case 'admin_resend_code':
            if ($method !== 'POST') {
                respond(['ok' => false, 'error' => 'Método no permitido.'], 405);
            }
            requireStaff($pdo);
            $body = getJsonBody();
            $cid = (int) ($body['id'] ?? 0);
            $cStmt = $pdo->prepare("SELECT id, name, email FROM users WHERE id = ? AND role = 'cliente'");
            $cStmt->execute([$cid]);
            $client = $cStmt->fetch();
            if (!$client) {
                respond(['ok' => false, 'error' => 'Cliente no encontrado.'], 404);
            }

            $pdo->prepare('UPDATE password_tokens SET used = 1 WHERE user_id = ?')->execute([(int) $client['id']]);
            $code = str_pad((string) random_int(0, 999999), 6, '0', STR_PAD_LEFT);
            $expiresAt = date('Y-m-d H:i:s', time() + 1800);
            $pdo->prepare('INSERT INTO password_tokens (user_id, code_hash, expires_at) VALUES (?, ?, ?)')
                ->execute([(int) $client['id'], password_hash($code, PASSWORD_DEFAULT), $expiresAt]);

            $mailBody = "Hola {$client['name']},\n\n"
                . "Desde Millán Chiclana te hemos reenviado tu código de acceso para el Portal de Clientes.\n\n"
                . "Tu código de verificación es: {$code} (válido 30 minutos)\n\n"
                . "Accede a https://millanchiclana.com/portal-clientes y entra en \"Solicitar Contraseña\" para introducir este código.\n\n"
                . "Millán Chiclana · Tel. 956 53 61 04";
            sendPortalEmail($client['email'], 'Código de acceso reenviado — Portal de Clientes Millán Chiclana', $mailBody);

            $resp = ['ok' => true, 'message' => "Código de acceso reenviado a {$client['email']}."];
            if (isLocalhostEnv()) {
                $resp['local_demo_code'] = $code;
                $resp['message'] = "Código reenviado a {$client['email']} (código local: {$code}).";
            }
            respond($resp);

        case 'admin_list_inquiries':
            requireStaff($pdo);
            $stmt = $pdo->query("
                SELECT i.*, d.doc_number, d.doc_type, d.title AS doc_title, u.name AS client_name, u.email AS client_email, u.phone AS client_phone
                FROM document_inquiries i
                JOIN documents d ON d.id = i.document_id
                JOIN users u ON u.id = i.user_id
                ORDER BY i.created_at DESC, i.id DESC
                LIMIT 50
            ");
            respond(['ok' => true, 'inquiries' => $stmt->fetchAll()]);

        case 'admin_create_document':
            if ($method !== 'POST') {
                respond(['ok' => false, 'error' => 'Método no permitido.'], 405);
            }
            $staffActor = requireStaff($pdo);

            $clientMode = cleanText($_POST['client_mode'] ?? 'existing', 20);
            $clientId = (int) ($_POST['client_id'] ?? 0);
            $clientCreatedNow = false;
            $clientRow = null;

            if ($clientMode === 'new') {
                $cName = cleanText($_POST['new_client_name'] ?? '', 140);
                $cCode = cleanText($_POST['new_client_code'] ?? '', 30);
                $cCif = normalizeCifDni($_POST['new_client_cif'] ?? '');
                $cAddr = parseAddressFields($_POST, 'new_client_');
                $cPhone = cleanText($_POST['new_client_phone'] ?? '', 30);
                $cEmail = strtolower(cleanText($_POST['new_client_email'] ?? '', 160));
                $cType = cleanText($_POST['new_client_type'] ?? 'Profesional', 30);
                if (!in_array($cType, CLIENT_TYPES, true)) {
                    $cType = 'Profesional';
                }

                if (mb_strlen($cName) < 2) {
                    respond(['ok' => false, 'error' => 'La razón social o nombre y apellidos del cliente es obligatoria.'], 422);
                }
                if (!isValidSpanishCifDni($cCif)) {
                    respond(['ok' => false, 'error' => 'El CIF, DNI o NIE no tiene un formato válido (ej. 75741452Z o B72232101).'], 422);
                }
                if (!filter_var($cEmail, FILTER_VALIDATE_EMAIL)) {
                    respond(['ok' => false, 'error' => 'El correo electrónico del cliente es obligatorio y debe ser válido.'], 422);
                }

                // Bloquear duplicados por Correo electrónico
                $dupEmail = $pdo->prepare('SELECT id, name, email FROM users WHERE email = ?');
                $dupEmail->execute([$cEmail]);
                if ($foundEmail = $dupEmail->fetch()) {
                    respond([
                        'ok'    => false,
                        'error' => "Ya existe un cliente con el correo {$cEmail} ({$foundEmail['name']}). Selecciónalo en 'Cliente existente' para evitar duplicados.",
                    ], 409);
                }

                // Bloquear duplicados por CIF / DNI
                $dupCif = $pdo->prepare("SELECT id, name, cif FROM users WHERE cif = ? AND role = 'cliente'");
                $dupCif->execute([$cCif]);
                if ($foundCif = $dupCif->fetch()) {
                    respond([
                        'ok'    => false,
                        'error' => "Ya existe un cliente registrado con el CIF/DNI {$cCif} ({$foundCif['name']}). No se pueden crear dos empresas ni personas físicas con el mismo CIF/DNI.",
                    ], 409);
                }

                $pdo->prepare('
                    INSERT INTO users (name, company, client_code, cif, address, street, postal_code, city, province, country, phone, email, client_type, password_hash, role, email_notifications, password_set)
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, "", "cliente", 1, 0)
                ')->execute([$cName, $cName, $cCode, $cCif, $cAddr['address'], $cAddr['street'], $cAddr['postal_code'], $cAddr['city'], $cAddr['province'], $cAddr['country'], $cPhone, $cEmail, $cType]);
                $clientId = (int) $pdo->lastInsertId();
                $clientCreatedNow = true;
                $cStmt = $pdo->prepare('SELECT * FROM users WHERE id = ?');
                $cStmt->execute([$clientId]);
                $clientRow = $cStmt->fetch();
            } else {
                $cStmt = $pdo->prepare('SELECT * FROM users WHERE id = ? AND role = "cliente"');
                $cStmt->execute([$clientId]);
                $clientRow = $cStmt->fetch();
                if (!$clientRow) {
                    respond(['ok' => false, 'error' => 'Selecciona un cliente válido o elige "Crear cliente nuevo".'], 422);
                }
            }

            $docType = cleanText($_POST['doc_type'] ?? 'Factura', 40);
            if (!in_array($docType, DOC_TYPES, true)) {
                $docType = 'Factura';
            }
            $title = cleanText($_POST['title'] ?? '', 180);
            $docDate = cleanText($_POST['doc_date'] ?? '', 20);
            if (!preg_match('/^\d{4}-\d{2}-\d{2}$/', $docDate)) {
                respond(['ok' => false, 'error' => 'La fecha del documento es obligatoria.'], 422);
            }
            $docNumber = cleanText($_POST['doc_number'] ?? '', 60);
            if ($docNumber === '') {
                respond(['ok' => false, 'error' => 'El número de documento es obligatorio.'], 422);
            }
            $dup = $pdo->prepare('SELECT deleted_at FROM documents WHERE doc_number = ? LIMIT 1');
            $dup->execute([$docNumber]);
            if ($dupRow = $dup->fetch()) {
                $inTrash = !empty($dupRow['deleted_at']);
                $errMsg = $inTrash
                    ? "Ya existe un documento con el número {$docNumber} en la Papelera. Restáuralo o vacíala antes de reutilizar ese número."
                    : "Ya existe un documento con el número {$docNumber}.";
                respond(['ok' => false, 'error' => $errMsg], 409);
            }

            $sede = cleanText($_POST['sede'] ?? 'Sede Exposición (N23)', 60);
            if (!in_array($sede, DOC_SEDES, true)) {
                $sede = DOC_SEDES[0];
            }
            $status = cleanText($_POST['status'] ?? '', 40);
            if ($status !== '' && !in_array($status, DOC_STATUSES, true)) {
                $status = '';
            }
            $rawAmount = trim(str_replace(',', '.', (string) ($_POST['amount'] ?? '')));
            if ($rawAmount === '' || !is_numeric($rawAmount)) {
                respond(['ok' => false, 'error' => 'El importe (€) es obligatorio.'], 422);
            }
            $amount = round((float) $rawAmount, 2);
            $dueDate = cleanText($_POST['due_date'] ?? '', 20);
            if ($dueDate !== '' && !preg_match('/^\d{4}-\d{2}-\d{2}$/', $dueDate)) {
                $dueDate = '';
            }
            $notes = cleanText($_POST['notes'] ?? '', 1200);
            $internalNotes = cleanText($_POST['internal_notes'] ?? '', 1500);
            $displayTitle = $title !== '' ? $title : "{$docType} {$docNumber}";

            $fileInfo = handleUploadedPdf($docNumber, [
                'doc_type'       => $docType,
                'doc_number'     => $docNumber,
                'doc_date'       => $docDate,
                'status'         => $status,
                'sede'           => $sede,
                'client_name'    => $clientRow['name'],
                'client_cif'     => $clientRow['cif'] ?? '',
                'client_address' => $clientRow['address'] ?? '',
                'title'          => $title,
                'amount'         => $amount,
                'notes'          => $notes,
            ], true);

            $pdo->prepare("
                INSERT INTO documents
                    (user_id, doc_number, doc_type, title, doc_date, due_date, amount, status, sede, notes, internal_notes, file_name, original_name, file_size, is_seen_by_client)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0)
            ")->execute([
                $clientId,
                $docNumber,
                $docType,
                $title,
                $docDate,
                $dueDate,
                $amount,
                $status,
                $sede,
                $notes,
                $internalNotes,
                $fileInfo['file_name'],
                $fileInfo['original_name'],
                $fileInfo['file_size'],
            ]);
            $docId = (int) $pdo->lastInsertId();

            // 1. Notificación interna en la campana del cliente
            $pdo->prepare('INSERT INTO notifications (user_id, document_id, title, message, is_read) VALUES (?, ?, ?, ?, 0)')
                ->execute([
                    $clientId,
                    $docId,
                    'Nuevo archivo: ' . $docType . ' ' . $docNumber,
                    'Ya tienes disponible "' . $displayTitle . '" (' . number_format($amount, 2, ',', '.') . ' €) en tu Área de Cliente.',
                ]);

            // 2. Aviso por correo electrónico si el cliente tiene activadas las notificaciones por email
            $emailSent = false;
            if ((int) $clientRow['email_notifications'] === 1) {
                $extraFirst = $clientCreatedNow
                    ? "\n\nHemos creado tu Área de Cliente con este correo electrónico. Para entrar por primera vez, accede al Portal de Clientes y pulsa en \"Solicitar Contraseña\" para recibir tu código de activación."
                    : '';
                $portalLink = 'https://millanchiclana.com/portal-clientes';
                if (!isset($clientRow['email_direct_link']) || (int) $clientRow['email_direct_link'] === 1) {
                    $portalLink .= '?doc=' . $docId;
                }
                $emailBody = "Hola {$clientRow['name']},\n\n"
                    . "Tienes un nuevo documento disponible en tu Portal de Clientes de Millán Chiclana:\n"
                    . "- Tipo: {$docType}\n"
                    . "- Número: {$docNumber}\n"
                    . "- Concepto: {$displayTitle}\n"
                    . "- Fecha: {$docDate}\n"
                    . "- Importe: " . number_format($amount, 2, ',', '.') . " €\n"
                    . $extraFirst . "\n\n"
                    . "Accede al portal en: {$portalLink}\n\n"
                    . "Millán Chiclana · Tel. 956 53 61 04";
                $emailSent = sendPortalEmail($clientRow['email'], "Nuevo {$docType} disponible ({$docNumber}) — Millán Chiclana", $emailBody);
            }

            $msg = "{$docType} {$docNumber} subido correctamente.";
            if ($clientCreatedNow) {
                $msg .= " Cuenta creada automáticamente para {$clientRow['email']} (deberá solicitar su contraseña).";
            }

            logActivity($pdo, $staffActor, 'Documento subido', "{$docType} {$docNumber} para {$clientRow['name']}");
            respond([
                'ok'                 => true,
                'document_id'        => $docId,
                'client_created_now' => $clientCreatedNow,
                'email_notified'     => $emailSent,
                'message'            => $msg,
            ], 201);

        case 'admin_update_document':
            if ($method !== 'POST') {
                respond(['ok' => false, 'error' => 'Método no permitido.'], 405);
            }
            $staffActor = requireStaff($pdo);

            $id = (int) ($_POST['id'] ?? 0);
            $stmt = $pdo->prepare('SELECT d.*, u.name AS client_name, u.email AS client_email, u.email_notifications, u.company AS client_company FROM documents d JOIN users u ON u.id = d.user_id WHERE d.id = ?');
            $stmt->execute([$id]);
            $existing = $stmt->fetch();
            if (!$existing) {
                respond(['ok' => false, 'error' => 'Documento no encontrado.'], 404);
            }

            $docType = cleanText($_POST['doc_type'] ?? $existing['doc_type'], 40);
            if (!in_array($docType, DOC_TYPES, true)) {
                $docType = $existing['doc_type'];
            }
            $docNumber = cleanText($_POST['doc_number'] ?? $existing['doc_number'], 60);
            if ($docNumber === '') {
                respond(['ok' => false, 'error' => 'El número de documento es obligatorio.'], 422);
            }
            $dupDoc = $pdo->prepare('SELECT id FROM documents WHERE doc_number = ? AND id != ?');
            $dupDoc->execute([$docNumber, $id]);
            if ($dupDoc->fetch()) {
                respond(['ok' => false, 'error' => "Ya existe otro documento con el número {$docNumber}."], 409);
            }

            $title = cleanText($_POST['title'] ?? '', 180);
            $docDate = cleanText($_POST['doc_date'] ?? '', 20);
            if (!preg_match('/^\d{4}-\d{2}-\d{2}$/', $docDate)) {
                respond(['ok' => false, 'error' => 'La fecha del documento es obligatoria.'], 422);
            }
            $sede = cleanText($_POST['sede'] ?? $existing['sede'], 60);
            if (!in_array($sede, DOC_SEDES, true)) {
                $sede = $existing['sede'];
            }
            $status = cleanText($_POST['status'] ?? '', 40);
            if ($status !== '' && !in_array($status, DOC_STATUSES, true)) {
                $status = $existing['status'];
            }
            $rawAmount = trim(str_replace(',', '.', (string) ($_POST['amount'] ?? '')));
            if ($rawAmount === '' || !is_numeric($rawAmount)) {
                respond(['ok' => false, 'error' => 'El importe (€) es obligatorio.'], 422);
            }
            $amount = round((float) $rawAmount, 2);
            $dueDate = array_key_exists('due_date', $_POST)
                ? cleanText($_POST['due_date'], 20)
                : (string) ($existing['due_date'] ?? '');
            if ($dueDate !== '' && !preg_match('/^\d{4}-\d{2}-\d{2}$/', $dueDate)) {
                $dueDate = '';
            }
            $notes = cleanText($_POST['notes'] ?? $existing['notes'], 1200);
            $internalNotes = array_key_exists('internal_notes', $_POST)
                ? cleanText($_POST['internal_notes'], 1500)
                : (string) ($existing['internal_notes'] ?? '');

            $fileInfo = handleUploadedPdf($docNumber, [], false);
            $fileName = $existing['file_name'];
            $origName = $existing['original_name'];
            $fileSize = (int) $existing['file_size'];

            if ($fileInfo !== null) {
                $oldPath = pdfStorageDir() . '/' . basename($existing['file_name']);
                if (is_file($oldPath)) {
                    @unlink($oldPath);
                }
                $fileName = $fileInfo['file_name'];
                $origName = $fileInfo['original_name'];
                $fileSize = $fileInfo['file_size'];
            }

            $pdo->prepare("
                UPDATE documents
                SET doc_number = ?, doc_type = ?, title = ?, doc_date = ?, due_date = ?, amount = ?, status = ?, sede = ?, notes = ?, internal_notes = ?,
                    file_name = ?, original_name = ?, file_size = ?, updated_at = datetime('now')
                WHERE id = ?
            ")->execute([$docNumber, $docType, $title, $docDate, $dueDate, $amount, $status, $sede, $notes, $internalNotes, $fileName, $origName, $fileSize, $id]);

            // Notificar automáticamente al cliente si una factura pasa a estado Pagada
            $notifiedPaid = false;
            if ($docType === 'Factura' && $existing['status'] !== 'Pagada' && $status === 'Pagada') {
                $pdo->prepare('INSERT INTO notifications (user_id, document_id, title, message, is_read) VALUES (?, ?, ?, ?, 0)')
                    ->execute([
                        (int) $existing['user_id'],
                        $id,
                        'Factura pagada: ' . $docNumber,
                        'Hemos registrado el pago de tu factura "' . $title . '" (' . number_format($amount, 2, ',', '.') . ' €). Gracias.',
                    ]);
                if ((int) ($existing['email_notifications'] ?? 0) === 1 && !empty($existing['client_email'])) {
                    sendPortalEmail(
                        $existing['client_email'],
                        "Pago confirmado: Factura {$docNumber} — Millán Chiclana",
                        "Hola {$existing['client_name']},\n\nTe confirmamos que tu factura {$docNumber} ({$title}) por importe de " . number_format($amount, 2, ',', '.') . " € figura ya como PAGADA en tu Portal de Clientes.\n\nUn saludo,\nMillán Chiclana",
                        $pdo
                    );
                }
                logActivity($pdo, $staffActor, 'Factura marcada pagada', "{$docNumber} ({$existing['client_name']})");
                $notifiedPaid = true;
            } else {
                logActivity($pdo, $staffActor, 'Documento editado', "{$docType} {$docNumber}");
            }

            $updMsg = "Documento {$docNumber} actualizado correctamente." . ($notifiedPaid ? ' Cliente notificado del pago.' : '');
            respond(['ok' => true, 'notified_paid' => $notifiedPaid, 'message' => $updMsg]);

        case 'admin_quick_status':
            if ($method !== 'POST') {
                respond(['ok' => false, 'error' => 'Método no permitido.'], 405);
            }
            $staffActor = requireStaff($pdo);
            $body = getJsonBody();
            $ids = $body['ids'] ?? [];
            if (!is_array($ids) && !empty($body['id'])) {
                $ids = [(int) $body['id']];
            }
            $status = cleanText($body['status'] ?? '', 40);
            if ($status !== '' && !in_array($status, DOC_STATUSES, true)) {
                respond(['ok' => false, 'error' => 'Estado no válido.'], 422);
            }

            $updated = 0;
            $paidNotified = 0;
            foreach ($ids as $rawId) {
                $docId = (int) $rawId;
                if ($docId <= 0) {
                    continue;
                }
                $stmt = $pdo->prepare('SELECT d.*, u.name AS client_name, u.email AS client_email, u.email_notifications FROM documents d JOIN users u ON u.id = d.user_id WHERE d.id = ?');
                $stmt->execute([$docId]);
                $doc = $stmt->fetch();
                if (!$doc || $doc['status'] === $status) {
                    continue;
                }
                $pdo->prepare("UPDATE documents SET status = ?, updated_at = datetime('now') WHERE id = ?")->execute([$status, $docId]);
                $updated++;

                if ($doc['doc_type'] === 'Factura' && $status === 'Pagada') {
                    $pdo->prepare('INSERT INTO notifications (user_id, document_id, title, message, is_read) VALUES (?, ?, ?, ?, 0)')
                        ->execute([
                            (int) $doc['user_id'],
                            $docId,
                            'Factura pagada: ' . $doc['doc_number'],
                            'Hemos registrado el pago de tu factura "' . $doc['title'] . '" (' . number_format((float) $doc['amount'], 2, ',', '.') . ' €). Gracias.',
                        ]);
                    if ((int) ($doc['email_notifications'] ?? 0) === 1 && !empty($doc['client_email'])) {
                        sendPortalEmail(
                            $doc['client_email'],
                            "Pago confirmado: Factura {$doc['doc_number']} — Millán Chiclana",
                            "Hola {$doc['client_name']},\n\nTe confirmamos que tu factura {$doc['doc_number']} ({$doc['title']}) por importe de " . number_format((float) $doc['amount'], 2, ',', '.') . " € figura ya como PAGADA en tu Portal de Clientes.\n\nUn saludo,\nMillán Chiclana",
                            $pdo
                        );
                    }
                    $paidNotified++;
                }
            }

            if ($updated > 0) {
                logActivity($pdo, $staffActor, 'Cambio rápido de estado', "{$updated} documento(s) pasados a '{$status}'");
            }
            $msg = $updated === 1
                ? "Estado actualizado a '{$status}'." . ($paidNotified ? ' Cliente notificado.' : '')
                : "{$updated} documentos actualizados a '{$status}'." . ($paidNotified ? " {$paidNotified} notificaciones de pago enviadas." : '');
            respond(['ok' => true, 'updated' => $updated, 'paid_notified' => $paidNotified, 'message' => $msg]);

        case 'admin_delete_document':
            if ($method !== 'POST') {
                respond(['ok' => false, 'error' => 'Método no permitido.'], 405);
            }
            $adminActor = requireAdmin($pdo);
            $body = getJsonBody();
            $id = (int) ($body['id'] ?? 0);

            $stmt = $pdo->prepare("SELECT * FROM documents WHERE id = ? AND deleted_at = ''");
            $stmt->execute([$id]);
            $doc = $stmt->fetch();
            if (!$doc) {
                respond(['ok' => false, 'error' => 'Documento no encontrado.'], 404);
            }

            $pdo->prepare("UPDATE documents SET deleted_at = datetime('now'), updated_at = datetime('now') WHERE id = ?")->execute([$id]);
            logActivity($pdo, $adminActor, 'Documento a papelera', "{$doc['doc_type']} {$doc['doc_number']} (se conservará 14 días)");
            respond(['ok' => true, 'message' => "Documento {$doc['doc_number']} enviado a la Papelera (podrás restaurarlo durante 14 días)."]);

        case 'admin_list_trash':
            requireAdmin($pdo);
            purgeExpiredTrashDocuments($pdo);
            $stmt = $pdo->query("
                SELECT d.id, d.doc_number, d.doc_type, d.title, d.doc_date, d.amount, d.deleted_at,
                       u.name AS client_name, u.cif AS client_cif
                FROM documents d
                JOIN users u ON u.id = d.user_id
                WHERE d.deleted_at != ''
                ORDER BY d.deleted_at DESC, d.id DESC
            ");
            $items = $stmt->fetchAll();
            $nowTs = time();
            foreach ($items as &$it) {
                $delTs = strtotime((string) $it['deleted_at']) ?: $nowTs;
                $elapsedDays = (int) floor(max(0, $nowTs - $delTs) / 86400);
                $it['days_left'] = max(0, 14 - $elapsedDays);
            }
            unset($it);
            respond(['ok' => true, 'items' => $items]);

        case 'admin_restore_document':
            if ($method !== 'POST') {
                respond(['ok' => false, 'error' => 'Método no permitido.'], 405);
            }
            $adminActor = requireAdmin($pdo);
            $body = getJsonBody();
            $id = (int) ($body['id'] ?? 0);
            $stmt = $pdo->prepare("SELECT * FROM documents WHERE id = ? AND deleted_at != ''");
            $stmt->execute([$id]);
            $doc = $stmt->fetch();
            if (!$doc) {
                respond(['ok' => false, 'error' => 'Documento no encontrado en la papelera.'], 404);
            }
            $pdo->prepare("UPDATE documents SET deleted_at = '', updated_at = datetime('now') WHERE id = ?")->execute([$id]);
            logActivity($pdo, $adminActor, 'Documento restaurado', "{$doc['doc_type']} {$doc['doc_number']} restaurado desde papelera");
            respond(['ok' => true, 'message' => "Documento {$doc['doc_number']} restaurado correctamente."]);

        case 'admin_permanent_delete_document':
            if ($method !== 'POST') {
                respond(['ok' => false, 'error' => 'Método no permitido.'], 405);
            }
            $adminActor = requireAdmin($pdo);
            $body = getJsonBody();
            $id = (int) ($body['id'] ?? 0);
            $stmt = $pdo->prepare("SELECT * FROM documents WHERE id = ? AND deleted_at != ''");
            $stmt->execute([$id]);
            $doc = $stmt->fetch();
            if (!$doc) {
                respond(['ok' => false, 'error' => 'Documento no encontrado en la papelera.'], 404);
            }
            $filePath = pdfStorageDir() . '/' . basename((string) $doc['file_name']);
            if (is_file($filePath)) {
                @unlink($filePath);
            }
            $pdo->prepare('DELETE FROM documents WHERE id = ?')->execute([$id]);
            logActivity($pdo, $adminActor, 'Documento borrado definitivo', "{$doc['doc_type']} {$doc['doc_number']}");
            respond(['ok' => true, 'message' => "Documento {$doc['doc_number']} eliminado definitivamente."]);

        case 'admin_empty_trash':
            if ($method !== 'POST') {
                respond(['ok' => false, 'error' => 'Método no permitido.'], 405);
            }
            $adminActor = requireAdmin($pdo);
            $rows = $pdo->query("SELECT id, file_name FROM documents WHERE deleted_at != ''")->fetchAll();
            $pdfDir = pdfStorageDir();
            $del = $pdo->prepare('DELETE FROM documents WHERE id = ?');
            foreach ($rows as $r) {
                $fp = $pdfDir . '/' . basename((string) $r['file_name']);
                if (is_file($fp)) {
                    @unlink($fp);
                }
                $del->execute([(int) $r['id']]);
            }
            $cnt = count($rows);
            logActivity($pdo, $adminActor, 'Papelera vaciada', "{$cnt} documentos eliminados definitivamente");
            respond(['ok' => true, 'deleted' => $cnt, 'message' => "Papelera vaciada ({$cnt} " . ($cnt === 1 ? 'documento eliminado' : 'documentos eliminados') . ').']);

        case 'admin_resend_document_email':
            if ($method !== 'POST') {
                respond(['ok' => false, 'error' => 'Método no permitido.'], 405);
            }
            $staffActor = requireStaff($pdo);
            $body = getJsonBody();
            $docId = (int) ($body['doc_id'] ?? 0);
            $customEmail = strtolower(cleanText($body['email'] ?? '', 160));

            $stmt = $pdo->prepare("SELECT d.*, u.name AS client_name, u.email AS client_email, u.email_direct_link FROM documents d JOIN users u ON u.id = d.user_id WHERE d.id = ? AND d.deleted_at = ''");
            $stmt->execute([$docId]);
            $doc = $stmt->fetch();
            if (!$doc) {
                respond(['ok' => false, 'error' => 'Documento no encontrado.'], 404);
            }

            $targetEmail = $customEmail !== '' ? $customEmail : strtolower((string) $doc['client_email']);
            if (!filter_var($targetEmail, FILTER_VALIDATE_EMAIL)) {
                respond(['ok' => false, 'error' => 'Introduce una dirección de correo electrónico válida.'], 422);
            }

            $displayTitle = $doc['title'] !== '' ? $doc['title'] : "{$doc['doc_type']} {$doc['doc_number']}";
            $portalLink = 'https://millanchiclana.com/portal-clientes';
            if (!isset($doc['email_direct_link']) || (int) $doc['email_direct_link'] === 1) {
                $portalLink .= '?doc=' . $docId;
            }
            $mailBody = "Hola {$doc['client_name']},\n\n"
                . "Te reenviamos la información de tu documento disponible en el Portal de Clientes de Millán Chiclana:\n"
                . "- Tipo: {$doc['doc_type']}\n"
                . "- Número: {$doc['doc_number']}\n"
                . "- Concepto: {$displayTitle}\n"
                . "- Fecha: {$doc['doc_date']}\n"
                . "- Importe: " . number_format((float) $doc['amount'], 2, ',', '.') . " €\n\n"
                . "Accede para visualizarlo o descargarlo en PDF:\n{$portalLink}\n\n"
                . "Un saludo,\nMillán Chiclana · Tel. 956 53 61 04";

            $sent = sendPortalEmail($targetEmail, "Reenvío: {$doc['doc_type']} {$doc['doc_number']} — Millán Chiclana", $mailBody, $pdo);
            logActivity($pdo, $staffActor, 'Documento reenviado por email', "{$doc['doc_type']} {$doc['doc_number']} -> {$targetEmail}");
            respond([
                'ok'        => true,
                'mail_sent' => $sent,
                'message'   => "Documento {$doc['doc_number']} reenviado a {$targetEmail}.",
            ]);

        case 'admin_send_payment_reminder':
            if ($method !== 'POST') {
                respond(['ok' => false, 'error' => 'Método no permitido.'], 405);
            }
            $staffActor = requireStaff($pdo);
            $body = getJsonBody();
            $docId = (int) ($body['doc_id'] ?? 0);

            $stmt = $pdo->prepare("SELECT d.*, u.name AS client_name, u.email AS client_email, u.email_notifications FROM documents d JOIN users u ON u.id = d.user_id WHERE d.id = ? AND d.deleted_at = ''");
            $stmt->execute([$docId]);
            $doc = $stmt->fetch();
            if (!$doc) {
                respond(['ok' => false, 'error' => 'Documento no encontrado.'], 404);
            }

            $dueStr = !empty($doc['due_date']) ? " (vencimiento: {$doc['due_date']})" : '';
            $amountFmt = number_format((float) $doc['amount'], 2, ',', '.') . ' €';
            $pdo->prepare('INSERT INTO notifications (user_id, document_id, title, message, is_read) VALUES (?, ?, ?, ?, 0)')
                ->execute([
                    (int) $doc['user_id'],
                    $docId,
                    "Recordatorio de pago: {$doc['doc_number']}",
                    "Te recordamos que tu {$doc['doc_type']} {$doc['doc_number']} por importe de {$amountFmt}{$dueStr} figura pendiente de pago.",
                ]);

            if ((int) ($doc['email_notifications'] ?? 0) === 1 && !empty($doc['client_email'])) {
                $mailBody = "Hola {$doc['client_name']},\n\n"
                    . "Te enviamos un recordatorio amistoso de que el documento {$doc['doc_type']} {$doc['doc_number']} por importe de {$amountFmt}{$dueStr} figura actualmente pendiente de pago en tu Portal de Clientes.\n\n"
                    . "Puedes consultar los datos de transferencia y descargar el PDF en:\nhttps://millanchiclana.com/portal-clientes?doc={$docId}\n\n"
                    . "Si ya realizaste el pago recientemente, por favor ignora este mensaje.\n\nUn saludo,\nMillán Chiclana · Tel. 956 53 61 04";
                sendPortalEmail($doc['client_email'], "Recordatorio de pago: {$doc['doc_number']} — Millán Chiclana", $mailBody, $pdo);
            }

            logActivity($pdo, $staffActor, 'Recordatorio de pago', "{$doc['doc_number']} -> {$doc['client_name']}");
            respond(['ok' => true, 'message' => "Recordatorio de pago enviado a {$doc['client_name']}."]);

        case 'admin_resolve_inquiry':
            if ($method !== 'POST') {
                respond(['ok' => false, 'error' => 'Método no permitido.'], 405);
            }
            $staffActor = requireStaff($pdo);
            $body = getJsonBody();
            $id = (int) ($body['id'] ?? 0);
            $reply = cleanText($body['reply'] ?? '', 1500);

            $iStmt = $pdo->prepare('
                SELECT i.*, d.doc_number, d.title AS doc_title, u.email AS client_email, u.name AS client_name, u.email_notifications
                FROM document_inquiries i
                JOIN documents d ON d.id = i.document_id
                JOIN users u ON u.id = i.user_id
                WHERE i.id = ?
            ');
            $iStmt->execute([$id]);
            $inq = $iStmt->fetch();
            if (!$inq) {
                respond(['ok' => false, 'error' => 'Consulta no encontrada.'], 404);
            }

            $pdo->prepare("UPDATE document_inquiries SET status = 'Respondida', admin_reply = ?, replied_at = datetime('now') WHERE id = ?")
                ->execute([$reply, $id]);

            // Notificar al cliente en su campana
            $notifMsg = $reply !== ''
                ? 'Respuesta de Millán Chiclana: ' . cleanText($reply, 180)
                : 'Tu consulta sobre ' . $inq['doc_number'] . ' ha sido atendida.';
            $pdo->prepare('INSERT INTO notifications (user_id, document_id, title, message, is_read) VALUES (?, ?, ?, ?, 0)')
                ->execute([(int) $inq['user_id'], (int) $inq['document_id'], 'Respuesta a tu consulta (' . $inq['doc_number'] . ')', $notifMsg]);

            if ((int) $inq['email_notifications'] === 1 && $reply !== '') {
                sendPortalEmail(
                    $inq['client_email'],
                    'Respuesta a tu consulta sobre ' . $inq['doc_number'] . ' — Millán Chiclana',
                    "Hola {$inq['client_name']},\n\nHemos respondido a tu consulta sobre {$inq['doc_number']} ({$inq['doc_title']}):\n\n\"{$reply}\"\n\nPuedes ver el detalle en tu Portal de Clientes.\nMillán Chiclana · Tel. 956 53 61 04"
                );
            }

            logActivity($pdo, $staffActor, 'Consulta respondida', "Documento {$inq['doc_number']} ({$inq['client_name']})");
            respond(['ok' => true, 'message' => 'Respuesta guardada y cliente notificado.']);

        case 'admin_delete_inquiry':
            if ($method !== 'POST') {
                respond(['ok' => false, 'error' => 'Método no permitido.'], 405);
            }
            $staffActor = requireStaff($pdo);
            $body = getJsonBody();
            $id = (int) ($body['id'] ?? 0);
            $iStmt = $pdo->prepare('SELECT i.id, d.doc_number, u.name AS client_name FROM document_inquiries i JOIN documents d ON d.id = i.document_id JOIN users u ON u.id = i.user_id WHERE i.id = ?');
            $iStmt->execute([$id]);
            $inq = $iStmt->fetch();
            if (!$inq) {
                respond(['ok' => false, 'error' => 'Consulta no encontrada.'], 404);
            }
            $pdo->prepare('DELETE FROM document_inquiries WHERE id = ?')->execute([$id]);
            logActivity($pdo, $staffActor, 'Consulta eliminada', "Documento {$inq['doc_number']} ({$inq['client_name']})");
            respond(['ok' => true, 'message' => 'Consulta eliminada correctamente.']);

        case 'admin_activity_logs':
            requireAdmin($pdo);
            pruneAuditLogsByRetention($pdo);
            $settings = getPortalSettings($pdo);
            $ret = (string) ($settings['audit_retention_days'] ?? 'never');
            if (!in_array($ret, ['7', '14', '30', '90', 'never'], true)) {
                $ret = 'never';
            }
            $perPage = (int) ($_GET['per_page'] ?? 25);
            if (!in_array($perPage, [10, 25, 50, 100, 200], true)) {
                $perPage = 25;
            }
            $totalCount = (int) $pdo->query('SELECT COUNT(*) FROM activity_logs')->fetchColumn();
            $totalPages = max(1, (int) ceil($totalCount / $perPage));
            $page = max(1, min($totalPages, (int) ($_GET['page'] ?? 1)));
            $offset = ($page - 1) * $perPage;

            $stmt = $pdo->prepare('SELECT * FROM activity_logs ORDER BY id DESC LIMIT ? OFFSET ?');
            $stmt->bindValue(1, $perPage, PDO::PARAM_INT);
            $stmt->bindValue(2, $offset, PDO::PARAM_INT);
            $stmt->execute();
            respond([
                'ok'             => true,
                'logs'           => $stmt->fetchAll(),
                'total_count'    => $totalCount,
                'page'           => $page,
                'per_page'       => $perPage,
                'total_pages'    => $totalPages,
                'retention_days' => $ret,
            ]);

        case 'admin_save_audit_retention':
            if ($method !== 'POST') {
                respond(['ok' => false, 'error' => 'Método no permitido.'], 405);
            }
            $adminActor = requireAdmin($pdo);
            $body = getJsonBody();
            $ret = (string) ($body['retention_days'] ?? 'never');
            if (!in_array($ret, ['7', '14', '30', '90', 'never'], true)) {
                respond(['ok' => false, 'error' => 'Periodo de retención no válido.'], 422);
            }
            $pdo->prepare('INSERT INTO portal_settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
                ->execute(['audit_retention_days', $ret]);
            $pruned = pruneAuditLogsByRetention($pdo);
            $label = $ret === 'never' ? 'No borrar nunca' : "{$ret} días";
            logActivity($pdo, $adminActor, 'Retención de auditoría', "Configurada en: {$label}" . ($pruned > 0 ? " ({$pruned} antiguos eliminados)" : ''));
            respond([
                'ok'             => true,
                'retention_days' => $ret,
                'pruned'         => $pruned,
                'message'        => "Retención de auditoría guardada ({$label})" . ($pruned > 0 ? " · {$pruned} registros antiguos eliminados." : '.'),
            ]);

        case 'admin_purge_audit':
            if ($method !== 'POST') {
                respond(['ok' => false, 'error' => 'Método no permitido.'], 405);
            }
            requireAdmin($pdo);
            $body = getJsonBody();
            $mode = (string) ($body['mode'] ?? '');
            if ($mode === 'all') {
                $deleted = (int) $pdo->exec('DELETE FROM activity_logs');
                respond([
                    'ok'      => true,
                    'deleted' => $deleted,
                    'message' => "Se han eliminado todos los registros de auditoría ({$deleted} eventos).",
                ]);
            }
            if ($mode === 'older_than') {
                $days = (int) ($body['days'] ?? 0);
                if ($days < 1 || $days > 3650) {
                    respond(['ok' => false, 'error' => 'Indica un número de días válido (entre 1 y 3650).'], 422);
                }
                $stmt = $pdo->prepare("DELETE FROM activity_logs WHERE created_at < datetime('now', '-' || ? || ' days')");
                $stmt->execute([$days]);
                $deleted = $stmt->rowCount();
                respond([
                    'ok'      => true,
                    'deleted' => $deleted,
                    'message' => $deleted > 0
                        ? "Se eliminaron {$deleted} registros de auditoría anteriores a {$days} días."
                        : "No había registros de auditoría con más de {$days} días de antigüedad.",
                ]);
            }
            respond(['ok' => false, 'error' => 'Modo de borrado no válido.'], 422);

        case 'admin_get_settings':
            requireAdmin($pdo);
            $s = getPortalSettings($pdo);
            $s['smtp_pass_set'] = ($s['smtp_pass'] !== '');
            $s['smtp_pass'] = '';
            respond(['ok' => true, 'settings' => $s]);

        case 'admin_save_settings':
            if ($method !== 'POST') {
                respond(['ok' => false, 'error' => 'Método no permitido.'], 405);
            }
            $adminActor = requireAdmin($pdo);
            $body = getJsonBody();
            $current = getPortalSettings($pdo);

            $bannerStyle = (string) ($body['global_banner_style'] ?? $current['global_banner_style'] ?? 'info');
            if (!in_array($bannerStyle, ['info', 'warning', 'success'], true)) {
                $bannerStyle = 'info';
            }
            $smtpEnc = (string) ($body['smtp_encryption'] ?? $current['smtp_encryption'] ?? 'tls');
            if (!in_array($smtpEnc, ['tls', 'ssl', 'none'], true)) {
                $smtpEnc = 'tls';
            }

            $allowedKeys = [
                'bank_holder'           => cleanText($body['bank_holder'] ?? $current['bank_holder'], 160),
                'bank_iban'             => strtoupper(cleanText($body['bank_iban'] ?? $current['bank_iban'], 40)),
                'contact_email'         => strtolower(cleanText($body['contact_email'] ?? $current['contact_email'], 160)),
                'global_banner_enabled' => !empty($body['global_banner_enabled']) ? '1' : '0',
                'global_banner_text'    => cleanText($body['global_banner_text'] ?? '', 300),
                'global_banner_style'   => $bannerStyle,
                'mail_mode'             => ($body['mail_mode'] ?? 'native') === 'smtp' ? 'smtp' : 'native',
                'mail_from'             => strtolower(cleanText($body['mail_from'] ?? $current['mail_from'], 160)),
                'smtp_host'             => cleanText($body['smtp_host'] ?? '', 160),
                'smtp_port'             => (string) max(1, (int) ($body['smtp_port'] ?? 587)),
                'smtp_user'             => cleanText($body['smtp_user'] ?? '', 160),
                'smtp_encryption'       => $smtpEnc,
            ];
            $newSmtpPass = (string) ($body['smtp_pass'] ?? '');
            if ($newSmtpPass !== '') {
                $allowedKeys['smtp_pass'] = $newSmtpPass;
            }

            $up = $pdo->prepare('INSERT INTO portal_settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value');
            foreach ($allowedKeys as $k => $v) {
                $up->execute([$k, $v]);
            }
            logActivity($pdo, $adminActor, 'Ajustes actualizados', 'Configuración de IBAN, Banner y Correo');
            respond(['ok' => true, 'message' => 'Ajustes del portal guardados correctamente.']);

        case 'admin_email_preview':
            requireAdmin($pdo);
            $sampleBody = "Hola Construcciones La Barrosa S.L. (Laura Domínguez),\n\n"
                . "Has solicitado establecer o recuperar tu contraseña para el Portal de Clientes de Millán Chiclana.\n\n"
                . "Tu código de verificación es: 551292\n"
                . "(Válido durante 30 minutos)\n\n"
                . "Introduce este código en el portal junto con tu nueva contraseña para acceder a tus facturas, presupuestos y albaranes.\n\n"
                . "Accede al portal en: https://millanchiclana.com/portal-clientes\n\n"
                . "Un saludo,\nMillán Chiclana · Tel. 956 53 61 04";
            $html = buildCorporateEmailHtml('Código de acceso — Portal de Clientes Millán Chiclana', $sampleBody);
            if (isLocalhostEnv()) {
                $html = str_replace('https://millanchiclana.com/assets/img/logo-millan.png', '/assets/img/logo-millan.png', $html);
            }
            header('Content-Type: text/html; charset=utf-8');
            header('Cache-Control: no-store');
            echo $html;
            exit;

        // ====================================================================
        // ENVÍO MASIVO DE AVISOS / MENSAJES (ADMIN Y EMPLEADO / COMERCIAL)
        // ====================================================================
        case 'admin_broadcast_message':
            if ($method !== 'POST') {
                respond(['ok' => false, 'error' => 'Método no permitido.'], 405);
            }
            $staffActor = requireStaff($pdo);
            $body = getJsonBody();

            $audience = cleanText($body['audience'] ?? 'clients_all', 30);
            $allowedAudiences = ['clients_all', 'clients_pro', 'clients_part', 'all_users'];
            if (!in_array($audience, $allowedAudiences, true)) {
                $audience = 'clients_all';
            }
            if ($audience === 'all_users' && $staffActor['role'] !== 'admin') {
                $audience = 'clients_all';
            }

            $title = cleanText($body['title'] ?? '', 120);
            $message = cleanText($body['message'] ?? '', 1000);
            $sendEmail = !empty($body['send_email']);

            if (mb_strlen($title) < 3) {
                respond(['ok' => false, 'error' => 'El asunto del aviso debe tener al menos 3 caracteres.'], 422);
            }
            if (mb_strlen($message) < 5) {
                respond(['ok' => false, 'error' => 'El mensaje debe tener al menos 5 caracteres.'], 422);
            }

            $whereSql = match ($audience) {
                'clients_pro'  => "role = 'cliente' AND is_active = 1 AND client_type = 'Profesional'",
                'clients_part' => "role = 'cliente' AND is_active = 1 AND client_type = 'Particular'",
                'all_users'    => "role IN ('cliente', 'empleado') AND is_active = 1 AND id != " . (int) $staffActor['id'],
                default        => "role = 'cliente' AND is_active = 1",
            };

            $recipients = $pdo->query("SELECT id, name, email, email_notifications FROM users WHERE {$whereSql}")->fetchAll();
            if (count($recipients) === 0) {
                respond(['ok' => false, 'error' => 'No hay destinatarios activos en el grupo seleccionado.'], 404);
            }

            $insNotif = $pdo->prepare('INSERT INTO notifications (user_id, document_id, title, message, is_read) VALUES (?, NULL, ?, ?, 0)');
            $notifiedCount = 0;
            $emailedCount = 0;

            foreach ($recipients as $r) {
                $insNotif->execute([(int) $r['id'], $title, $message]);
                $notifiedCount++;

                if ($sendEmail && (int) ($r['email_notifications'] ?? 0) === 1 && !empty($r['email'])) {
                    $mailBody = "Hola {$r['name']},\n\n"
                        . "{$message}\n\n"
                        . "Puedes consultar tus documentos y avisos en el Portal de Clientes:\n"
                        . "https://millanchiclana.com/portal-clientes\n\n"
                        . "Un saludo,\nMillán Chiclana · Tel. 956 53 61 04";
                    if (sendPortalEmail($r['email'], "{$title} — Millán Chiclana", $mailBody, $pdo)) {
                        $emailedCount++;
                    }
                }
            }

            $audLabel = match ($audience) {
                'clients_pro'  => 'Clientes Profesionales',
                'clients_part' => 'Clientes Particulares',
                'all_users'    => 'Todos los usuarios (Clientes y Empleados)',
                default        => 'Todos los clientes',
            };
            logActivity(
                $pdo,
                $staffActor,
                'Aviso masivo enviado',
                "{$audLabel}: \"{$title}\" ({$notifiedCount} notificados" . ($sendEmail ? ", {$emailedCount} emails" : '') . ")"
            );

            $summaryMsg = "Aviso enviado correctamente a {$notifiedCount} " . ($notifiedCount === 1 ? 'usuario' : 'usuarios') . " en el portal.";
            if ($sendEmail) {
                $summaryMsg .= " También se enviaron {$emailedCount} correos electrónicos.";
            }
            respond([
                'ok'             => true,
                'notified_count' => $notifiedCount,
                'emailed_count'  => $emailedCount,
                'message'        => $summaryMsg,
            ]);

        // ====================================================================
        // PANEL DE EMPLEADOS (SOLO ADMINISTRADOR)
        // ====================================================================
        case 'admin_list_staff':
            requireAdmin($pdo);
            $stmt = $pdo->query("
                SELECT id, name, email, phone, staff_sede, can_view_stats, is_active, created_at
                FROM users
                WHERE role = 'empleado'
                ORDER BY name ASC
            ");
            $rows = $stmt->fetchAll();
            foreach ($rows as &$r) {
                $r['is_active'] = (int) $r['is_active'] === 1;
                $r['can_view_stats'] = (int) $r['can_view_stats'] === 1;
                $r['staff_sede'] = $r['staff_sede'] ?: 'Ambas Sedes';
            }
            unset($r);
            respond(['ok' => true, 'staff' => $rows]);

        case 'admin_create_staff':
            if ($method !== 'POST') {
                respond(['ok' => false, 'error' => 'Método no permitido.'], 405);
            }
            $adminActor = requireAdmin($pdo);
            $body = getJsonBody();
            $name = cleanText($body['name'] ?? '', 140);
            $email = strtolower(cleanText($body['email'] ?? '', 160));
            $phone = cleanText($body['phone'] ?? '', 30);
            $sede = cleanText($body['staff_sede'] ?? 'Ambas Sedes', 60);
            if (!in_array($sede, DOC_SEDES, true)) {
                $sede = 'Ambas Sedes';
            }
            $canStats = !empty($body['can_view_stats']) ? 1 : 0;
            $pass = (string) ($body['password'] ?? '');

            if (mb_strlen($name) < 2) {
                respond(['ok' => false, 'error' => 'El nombre completo del empleado es obligatorio.'], 422);
            }
            if (!filter_var($email, FILTER_VALIDATE_EMAIL)) {
                respond(['ok' => false, 'error' => 'Introduce un correo electrónico válido para el empleado.'], 422);
            }
            if (strlen($pass) < 6) {
                respond(['ok' => false, 'error' => 'La contraseña inicial debe tener al menos 6 caracteres.'], 422);
            }

            $dup = $pdo->prepare('SELECT id, name FROM users WHERE email = ?');
            $dup->execute([$email]);
            if ($dupRow = $dup->fetch()) {
                respond(['ok' => false, 'error' => "Ya existe una cuenta registrada con el correo {$email} ({$dupRow['name']})."], 409);
            }

            $pdo->prepare("
                INSERT INTO users (name, company, cif, address, phone, email, password_hash, role, staff_sede, can_view_stats, email_notifications, password_set, is_active)
                VALUES (?, 'Millán Servicios Montajes e Interiorismos S.L.', 'B72232101', 'Av. Bahía de Algeciras N23, 11130 Chiclana de la Frontera', ?, ?, ?, 'empleado', ?, ?, 1, 1, 1)
            ")->execute([$name, $phone, $email, password_hash($pass, PASSWORD_DEFAULT), $sede, $canStats]);
            $newStaffId = (int) $pdo->lastInsertId();

            logActivity($pdo, $adminActor, 'Empleado creado', "{$name} ({$email} · {$sede})");
            respond(['ok' => true, 'id' => $newStaffId, 'message' => "Empleado \"{$name}\" creado correctamente."], 201);

        case 'admin_update_staff':
            if ($method !== 'POST') {
                respond(['ok' => false, 'error' => 'Método no permitido.'], 405);
            }
            $adminActor = requireAdmin($pdo);
            $body = getJsonBody();
            $sid = (int) ($body['id'] ?? 0);
            $name = cleanText($body['name'] ?? '', 140);
            $email = strtolower(cleanText($body['email'] ?? '', 160));
            $phone = cleanText($body['phone'] ?? '', 30);
            $sede = cleanText($body['staff_sede'] ?? 'Ambas Sedes', 60);
            if (!in_array($sede, DOC_SEDES, true)) {
                $sede = 'Ambas Sedes';
            }
            $canStats = !empty($body['can_view_stats']) ? 1 : 0;
            $pass = (string) ($body['password'] ?? '');

            if ($sid <= 0) {
                respond(['ok' => false, 'error' => 'Empleado no válido.'], 422);
            }
            if (mb_strlen($name) < 2) {
                respond(['ok' => false, 'error' => 'El nombre completo del empleado es obligatorio.'], 422);
            }
            if (!filter_var($email, FILTER_VALIDATE_EMAIL)) {
                respond(['ok' => false, 'error' => 'Introduce un correo electrónico válido.'], 422);
            }
            $dup = $pdo->prepare('SELECT id, name FROM users WHERE email = ? AND id != ?');
            $dup->execute([$email, $sid]);
            if ($dupRow = $dup->fetch()) {
                respond(['ok' => false, 'error' => "Ya existe otro usuario con el correo {$email} ({$dupRow['name']})."], 409);
            }

            if ($pass !== '') {
                if (strlen($pass) < 6) {
                    respond(['ok' => false, 'error' => 'La nueva contraseña debe tener al menos 6 caracteres.'], 422);
                }
                $pdo->prepare("UPDATE users SET name = ?, email = ?, phone = ?, staff_sede = ?, can_view_stats = ?, password_hash = ?, password_set = 1 WHERE id = ? AND role = 'empleado'")
                    ->execute([$name, $email, $phone, $sede, $canStats, password_hash($pass, PASSWORD_DEFAULT), $sid]);
            } else {
                $pdo->prepare("UPDATE users SET name = ?, email = ?, phone = ?, staff_sede = ?, can_view_stats = ? WHERE id = ? AND role = 'empleado'")
                    ->execute([$name, $email, $phone, $sede, $canStats, $sid]);
            }

            logActivity($pdo, $adminActor, 'Empleado editado', "{$name} ({$email})");
            respond(['ok' => true, 'message' => 'Datos del empleado actualizados correctamente.']);

        case 'admin_change_staff_password':
            if ($method !== 'POST') {
                respond(['ok' => false, 'error' => 'Método no permitido.'], 405);
            }
            $adminActor = requireAdmin($pdo);
            $body = getJsonBody();
            $sid = (int) ($body['id'] ?? 0);
            $newPass = (string) ($body['new_password'] ?? '');
            $confirmPass = (string) ($body['confirm_password'] ?? '');

            if ($sid <= 0) {
                respond(['ok' => false, 'error' => 'Empleado no válido.'], 422);
            }
            if (strlen($newPass) < 6) {
                respond(['ok' => false, 'error' => 'La nueva contraseña debe tener al menos 6 caracteres.'], 422);
            }
            if ($newPass !== $confirmPass) {
                respond(['ok' => false, 'error' => 'La nueva contraseña y su confirmación no coinciden.'], 422);
            }
            $st = $pdo->prepare("SELECT id, name, email FROM users WHERE id = ? AND role = 'empleado'");
            $st->execute([$sid]);
            $emp = $st->fetch();
            if (!$emp) {
                respond(['ok' => false, 'error' => 'Empleado no encontrado.'], 404);
            }

            $pdo->prepare("UPDATE users SET password_hash = ?, password_set = 1, failed_login_attempts = 0, locked_until = '' WHERE id = ? AND role = 'empleado'")
                ->execute([password_hash($newPass, PASSWORD_DEFAULT), $sid]);
            logActivity($pdo, $adminActor, 'Contraseña de empleado cambiada', "{$emp['name']} ({$emp['email']})");
            respond(['ok' => true, 'message' => "Contraseña de \"{$emp['name']}\" actualizada correctamente."]);

        case 'admin_toggle_staff':
            if ($method !== 'POST') {
                respond(['ok' => false, 'error' => 'Método no permitido.'], 405);
            }
            $adminActor = requireAdmin($pdo);
            $body = getJsonBody();
            $sid = (int) ($body['id'] ?? 0);
            $active = !empty($body['is_active']) ? 1 : 0;
            $pdo->prepare("UPDATE users SET is_active = ? WHERE id = ? AND role = 'empleado'")->execute([$active, $sid]);
            logActivity($pdo, $adminActor, $active ? 'Empleado reactivado' : 'Empleado desactivado', "ID #{$sid}");
            respond(['ok' => true, 'message' => $active ? 'Acceso del empleado reactivado.' : 'Acceso del empleado desactivado.']);

        case 'admin_delete_staff':
            if ($method !== 'POST') {
                respond(['ok' => false, 'error' => 'Método no permitido.'], 405);
            }
            $adminActor = requireAdmin($pdo);
            $body = getJsonBody();
            $sid = (int) ($body['id'] ?? 0);
            $st = $pdo->prepare("SELECT id, name, email FROM users WHERE id = ? AND role = 'empleado'");
            $st->execute([$sid]);
            $emp = $st->fetch();
            if (!$emp) {
                respond(['ok' => false, 'error' => 'Empleado no encontrado.'], 404);
            }
            $pdo->prepare("DELETE FROM users WHERE id = ? AND role = 'empleado'")->execute([$sid]);
            logActivity($pdo, $adminActor, 'Empleado eliminado', "{$emp['name']} ({$emp['email']})");
            respond(['ok' => true, 'message' => "Empleado \"{$emp['name']}\" eliminado correctamente."]);

        // ====================================================================
        // ESTADÍSTICAS INTERNAS (ADMIN + EMPLEADOS AUTORIZADOS)
        // ====================================================================
        case 'admin_stats':
            $staffActor = requireStaff($pdo);
            if ($staffActor['role'] !== 'admin' && empty($staffActor['can_view_stats'])) {
                respond(['ok' => false, 'error' => 'No tienes permiso para ver las estadísticas. Solicita acceso al Administrador.'], 403);
            }
            $year = cleanText($_GET['year'] ?? 'all', 10);
            $yearsRows = $pdo->query("SELECT DISTINCT strftime('%Y', doc_date) AS yr FROM documents WHERE deleted_at = '' AND doc_date != '' ORDER BY yr DESC")->fetchAll();
            $years = array_values(array_filter(array_column($yearsRows, 'yr')));

            $where = "WHERE d.deleted_at = ''";
            $params = [];
            if ($year !== '' && $year !== 'all' && preg_match('/^\d{4}$/', $year)) {
                $where = "WHERE d.deleted_at = '' AND strftime('%Y', d.doc_date) = ?";
                $params[] = $year;
            } else {
                $year = 'all';
            }

            $stmt = $pdo->prepare("
                SELECT d.doc_type, d.doc_date, d.amount, d.status, d.sede, d.user_id,
                       u.name AS client_name, u.cif AS client_cif
                FROM documents d
                JOIN users u ON u.id = d.user_id
                {$where}
            ");
            $stmt->execute($params);
            $rows = $stmt->fetchAll();

            $totalInvoiced = 0.0;
            $totalPaid = 0.0;
            $totalPending = 0.0;
            $invoiceCount = 0;
            $monthly = [];
            for ($m = 1; $m <= 12; $m++) {
                $key = str_pad((string) $m, 2, '0', STR_PAD_LEFT);
                $monthly[$key] = ['month' => $key, 'invoiced' => 0.0, 'paid' => 0.0, 'pending' => 0.0, 'count' => 0];
            }
            $bySede = [];
            $byType = [];
            $byClient = [];

            foreach ($rows as $r) {
                $amt = (float) $r['amount'];
                $isInv = in_array($r['doc_type'], INVOICE_DOC_TYPES, true);
                $isPayable = in_array($r['doc_type'], PAYABLE_INVOICE_TYPES, true);
                $mm = substr((string) $r['doc_date'], 5, 2);

                if ($isInv) {
                    $totalInvoiced += $amt;
                    $invoiceCount++;
                    if ($r['status'] === 'Pagada') {
                        $totalPaid += $amt;
                    } elseif ($isPayable && $r['status'] === 'Pendiente') {
                        $totalPending += $amt;
                    }
                    if (isset($monthly[$mm])) {
                        $monthly[$mm]['invoiced'] += $amt;
                        if ($r['status'] === 'Pagada') {
                            $monthly[$mm]['paid'] += $amt;
                        } elseif ($isPayable && $r['status'] === 'Pendiente') {
                            $monthly[$mm]['pending'] += $amt;
                        }
                        $monthly[$mm]['count']++;
                    }
                }

                $sedeKey = $r['sede'] ?: 'Sin sede';
                if (!isset($bySede[$sedeKey])) {
                    $bySede[$sedeKey] = ['sede' => $sedeKey, 'invoiced' => 0.0, 'docs' => 0];
                }
                $bySede[$sedeKey]['docs']++;
                if ($isInv) {
                    $bySede[$sedeKey]['invoiced'] += $amt;
                }

                $typeKey = $r['doc_type'];
                if (!isset($byType[$typeKey])) {
                    $byType[$typeKey] = ['type' => $typeKey, 'count' => 0, 'amount' => 0.0];
                }
                $byType[$typeKey]['count']++;
                $byType[$typeKey]['amount'] += $amt;

                $cid = (int) $r['user_id'];
                if (!isset($byClient[$cid])) {
                    $byClient[$cid] = [
                        'id'       => $cid,
                        'name'     => $r['client_name'],
                        'cif'      => $r['client_cif'] ?? '',
                        'docs'     => 0,
                        'invoiced' => 0.0,
                        'pending'  => 0.0,
                    ];
                }
                $byClient[$cid]['docs']++;
                if ($isInv) {
                    $byClient[$cid]['invoiced'] += $amt;
                    if ($isPayable && $r['status'] === 'Pendiente') {
                        $byClient[$cid]['pending'] += $amt;
                    }
                }
            }

            foreach ($monthly as &$mItem) {
                $mItem['invoiced'] = round($mItem['invoiced'], 2);
                $mItem['paid'] = round($mItem['paid'], 2);
                $mItem['pending'] = round($mItem['pending'], 2);
            }
            unset($mItem);

            $sedeList = array_values($bySede);
            usort($sedeList, fn($a, $b) => $b['invoiced'] <=> $a['invoiced']);
            foreach ($sedeList as &$sItem) {
                $sItem['invoiced'] = round($sItem['invoiced'], 2);
            }
            unset($sItem);

            $typeList = array_values($byType);
            usort($typeList, fn($a, $b) => $b['count'] <=> $a['count']);
            foreach ($typeList as &$tItem) {
                $tItem['amount'] = round($tItem['amount'], 2);
            }
            unset($tItem);

            $clientList = array_values($byClient);
            usort($clientList, fn($a, $b) => $b['invoiced'] <=> $a['invoiced']);
            $topClients = array_slice($clientList, 0, 10);
            foreach ($topClients as &$cItem) {
                $cItem['invoiced'] = round($cItem['invoiced'], 2);
                $cItem['pending'] = round($cItem['pending'], 2);
            }
            unset($cItem);

            $totalClients = (int) $pdo->query("SELECT COUNT(*) FROM users WHERE role = 'cliente'")->fetchColumn();
            $activeClients = (int) $pdo->query("SELECT COUNT(*) FROM users WHERE role = 'cliente' AND password_set = 1 AND is_active = 1")->fetchColumn();

            respond([
                'ok'            => true,
                'years'         => $years,
                'selected_year' => $year,
                'summary'       => [
                    'total_invoiced' => round($totalInvoiced, 2),
                    'total_paid'     => round($totalPaid, 2),
                    'total_pending'  => round($totalPending, 2),
                    'avg_invoice'    => $invoiceCount > 0 ? round($totalInvoiced / $invoiceCount, 2) : 0.0,
                    'invoice_count'  => $invoiceCount,
                    'docs_count'     => count($rows),
                    'total_clients'  => $totalClients,
                    'active_clients' => $activeClients,
                ],
                'monthly'       => array_values($monthly),
                'by_sede'       => $sedeList,
                'by_type'       => $typeList,
                'top_clients'   => $topClients,
            ]);

        // ====================================================================
        // COPIA DE SEGURIDAD COMPLETA EN 1 CLIC (SOLO ADMINISTRADOR)
        // ====================================================================
        case 'admin_download_backup':
            $adminActor = requireAdmin($pdo);
            if (!class_exists('ZipArchive')) {
                respond(['ok' => false, 'error' => 'La extensión ZIP no está disponible en este servidor PHP.'], 500);
            }

            $tmpZip = tempnam(sys_get_temp_dir(), 'millan_bkp_zip_');
            $tmpDb  = tempnam(sys_get_temp_dir(), 'millan_bkp_db_');
            @unlink($tmpDb); // SQLite VACUUM INTO requiere que el archivo destino no exista

            $dbCopied = false;
            try {
                $pdo->exec("VACUUM INTO " . $pdo->quote($tmpDb));
                $dbCopied = is_file($tmpDb);
            } catch (Throwable $e) {
                $dbCopied = @copy(PORTAL_DB_PATH, $tmpDb);
            }

            $zip = new ZipArchive();
            if (!$dbCopied || $zip->open($tmpZip, ZipArchive::OVERWRITE) !== true) {
                @unlink($tmpDb);
                @unlink($tmpZip);
                respond(['ok' => false, 'error' => 'No se pudo generar el archivo de copia de seguridad.'], 500);
            }

            $zip->addFile($tmpDb, 'data/portal_docs.sqlite');

            $pdfDir = pdfStorageDir();
            $pdfCount = 0;
            if (is_dir($pdfDir)) {
                $files = scandir($pdfDir);
                foreach ($files as $f) {
                    if ($f === '.' || $f === '..' || $f[0] === '.') {
                        continue;
                    }
                    $full = $pdfDir . '/' . $f;
                    if (is_file($full)) {
                        $zip->addFile($full, 'data/pdfs/' . $f);
                        $pdfCount++;
                    }
                }
            }

            $totalClients = (int) $pdo->query("SELECT COUNT(*) FROM users WHERE role = 'cliente'")->fetchColumn();
            $totalDocs    = (int) $pdo->query("SELECT COUNT(*) FROM documents")->fetchColumn();
            $readme = "COPIA DE SEGURIDAD — PORTAL DE CLIENTES MILLÁN CHICLANA\n"
                . "=======================================================\n"
                . "Fecha de generación: " . date('Y-m-d H:i:s') . "\n"
                . "Generada por: {$adminActor['name']} ({$adminActor['email']})\n"
                . "Clientes registrados: {$totalClients}\n"
                . "Documentos registrados: {$totalDocs}\n"
                . "Archivos PDF incluidos: {$pdfCount}\n\n"
                . "CÓMO RESTAURAR EN ARSYS:\n"
                . "1. Descomprime este ZIP.\n"
                . "2. Sube la carpeta data/ (portal_docs.sqlite y pdfs/) a la raíz de la web sustituyendo la existente.\n"
                . "3. Verifica que data/.htaccess esté presente y que PHP tenga permiso de escritura en data/.\n";
            $zip->addFromString('README_BACKUP.txt', $readme);
            $zip->close();
            @unlink($tmpDb);

            logActivity($pdo, $adminActor, 'Copia de seguridad', "Backup completo ZIP ({$totalClients} clientes, {$pdfCount} PDFs)");

            $filename = 'Millan_Backup_' . date('Y-m-d_Hi') . '.zip';
            header('Content-Type: application/zip');
            header('Content-Disposition: attachment; filename="' . $filename . '"');
            header('Content-Length: ' . filesize($tmpZip));
            header('Cache-Control: no-store');
            readfile($tmpZip);
            @unlink($tmpZip);
            exit;

        default:
            respond(['ok' => false, 'error' => 'Acción no reconocida.'], 400);
    }
} catch (Throwable $e) {
    respond([
        'ok'    => false,
        'error' => 'Error interno en el servidor del Portal de Clientes.',
    ], 500);
}
