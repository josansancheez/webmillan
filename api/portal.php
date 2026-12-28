<?php
declare(strict_types=1);

/**
 * Portal de Clientes - API REST (Autenticación + CRUD)
 * Millán Chiclana (Millán Servicios Montajes e Interiorismos S.L.)
 *
 * Almacenamiento persistente en SQLite (data/portal.sqlite) sin dependencias externas.
 */

header('Content-Type: application/json; charset=utf-8');
header('Cache-Control: no-store, no-cache, must-revalidate, max-age=0');
header('Pragma: no-cache');
header('X-Content-Type-Options: nosniff');

$isHttps = (!empty($_SERVER['HTTPS']) && $_SERVER['HTTPS'] !== 'off')
    || (isset($_SERVER['SERVER_PORT']) && (int) $_SERVER['SERVER_PORT'] === 443);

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

const ALLOWED_CATEGORIES = [
    'Pedido Almacén',
    'Presupuesto Exposición',
    'Reforma Integral',
    'Chimenea y Estufa',
];

const ALLOWED_SEDES = [
    'Sede Exposición (N23)',
    'Sede Almacén (N16)',
    'Ambas Sedes',
];

const ALLOWED_STATUSES = [
    'Borrador',
    'Pendiente',
    'En preparación',
    'Listo para recoger',
    'Entregado',
];

function respond(array $payload, int $status = 200): never
{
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
        respond(['ok' => false, 'error' => 'Formato JSON no válido.'], 400);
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

    $dbPath = $dataDir . '/portal.sqlite';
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
            phone TEXT NOT NULL DEFAULT '',
            email TEXT NOT NULL UNIQUE,
            password_hash TEXT NOT NULL,
            role TEXT NOT NULL DEFAULT 'cliente',
            created_at TEXT NOT NULL DEFAULT (datetime('now'))
        );
    ");

    $pdo->exec("
        CREATE TABLE IF NOT EXISTS portal_records (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            user_id INTEGER NOT NULL,
            reference TEXT NOT NULL UNIQUE,
            title TEXT NOT NULL,
            category TEXT NOT NULL,
            sede TEXT NOT NULL,
            status TEXT NOT NULL DEFAULT 'Pendiente',
            address TEXT NOT NULL DEFAULT '',
            materials TEXT NOT NULL DEFAULT '',
            estimated_amount REAL NOT NULL DEFAULT 0,
            target_date TEXT NOT NULL DEFAULT '',
            notes TEXT NOT NULL DEFAULT '',
            created_at TEXT NOT NULL DEFAULT (datetime('now')),
            updated_at TEXT NOT NULL DEFAULT (datetime('now')),
            FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
        );
    ");

    $count = (int) $pdo->query('SELECT COUNT(*) FROM users')->fetchColumn();
    if ($count > 0) {
        return;
    }

    // Sembrar cuentas iniciales para acceso y pruebas inmediatas
    $insertUser = $pdo->prepare(
        'INSERT INTO users (name, company, phone, email, password_hash, role) VALUES (?, ?, ?, ?, ?, ?)'
    );

    $insertUser->execute([
        'Carlos Mendoza',
        'Reformas Bahía S.L.',
        '654 321 987',
        'cliente@millanchiclana.com',
        password_hash('Millan2026!', PASSWORD_DEFAULT),
        'cliente',
    ]);
    $demoUserId = (int) $pdo->lastInsertId();

    $insertUser->execute([
        'Equipo Millán Chiclana',
        'Millán Servicios Montajes e Interiorismos S.L.',
        '956 53 61 04',
        'admin@millanchiclana.com',
        password_hash('Admin2026!', PASSWORD_DEFAULT),
        'admin',
    ]);

    // Sembrar registros realistas de ejemplo para el cliente demo
    $insertRecord = $pdo->prepare("
        INSERT INTO portal_records
            (user_id, reference, title, category, sede, status, address, materials, estimated_amount, target_date, notes)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ");

    $samples = [
        [
            $demoUserId,
            'MC-2026-001',
            'Reforma Baño Principal — Villa Sancti Petri',
            'Presupuesto Exposición',
            'Sede Exposición (N23)',
            'En preparación',
            'Urb. Novo Sancti Petri, Parcela 14, Chiclana',
            'Porcelánico rectificado 60x120 efecto piedra (42 m²), plato de ducha resina 160x80 blanco mate, mampara fija perfil negro, grifería empotrada termostática.',
            3480.50,
            date('Y-m-d', strtotime('+5 days')),
            'Cliente confirma acabado mate. Avisar 24h antes para descarga en puerta.',
        ],
        [
            $demoUserId,
            'MC-2026-002',
            'Suministro Obra Gruesa y Morteros — Chalet La Barrosa',
            'Pedido Almacén',
            'Sede Almacén (N16)',
            'Listo para recoger',
            'Camino de la Laguna 28, Chiclana de la Frontera',
            '40 sacos cemento cola C2TE S1, 2 palets ladrillo hueco doble, 2 big-bag arena lavada, 15 sacos mortero monocapa blanco, malla fibra de vidrio.',
            1245.00,
            date('Y-m-d', strtotime('+1 day')),
            'Recogida con camión pluma a primera hora (08:00h) en Nave N16.',
        ],
        [
            $demoUserId,
            'MC-2026-003',
            'Insertable de Leña Salón — Casa Centro Chiclana',
            'Chimenea y Estufa',
            'Sede Exposición (N23)',
            'Pendiente',
            'C/ La Vega 12, 11130 Chiclana de la Frontera',
            'Casete insertable de leña 80 cm doble combustión, kit tubería inoxidable doble pared 6m, rejillas de convección blancas y sombrero anti-viento.',
            2190.00,
            date('Y-m-d', strtotime('+12 days')),
            'Pendiente de validar altura exacta del tiro con el instalador.',
        ],
        [
            $demoUserId,
            'MC-2026-004',
            'Pavimento Exterior Antideslizante — Piscina Conil',
            'Reforma Integral',
            'Ambas Sedes',
            'Entregado',
            'Urb. Fuente del Gallo, Conil de la Frontera',
            'Pavimento porcelánico C3 antideslizante imitación madera (65 m²), coronación piscina, cemento cola flexible exterior y junta epoxi.',
            4120.00,
            date('Y-m-d', strtotime('-4 days')),
            'Entregado completo y firmado por encargado de obra.',
        ],
    ];

    foreach ($samples as $row) {
        $insertRecord->execute($row);
    }
}

function getAuthenticatedUser(PDO $pdo): ?array
{
    $userId = $_SESSION['portal_user_id'] ?? null;
    if (!$userId) {
        return null;
    }

    $stmt = $pdo->prepare('SELECT id, name, company, phone, email, role, created_at FROM users WHERE id = ?');
    $stmt->execute([(int) $userId]);
    $user = $stmt->fetch();

    if (!$user) {
        unset($_SESSION['portal_user_id']);
        return null;
    }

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

function generateReference(PDO $pdo): string
{
    $year = date('Y');
    $prefix = "MC-{$year}-";
    $stmt = $pdo->prepare('SELECT reference FROM portal_records WHERE reference LIKE ? ORDER BY id DESC LIMIT 1');
    $stmt->execute([$prefix . '%']);
    $last = $stmt->fetchColumn();

    $nextNum = 1;
    if (is_string($last) && preg_match('/-(\d+)$/', $last, $m)) {
        $nextNum = ((int) $m[1]) + 1;
    }

    do {
        $candidate = sprintf('%s%03d', $prefix, $nextNum);
        $check = $pdo->prepare('SELECT COUNT(*) FROM portal_records WHERE reference = ?');
        $check->execute([$candidate]);
        $exists = (int) $check->fetchColumn() > 0;
        $nextNum++;
    } while ($exists);

    return $candidate;
}

function validateRecordPayload(array $data): array
{
    $title = cleanText($data['title'] ?? '', 140);
    if (mb_strlen($title) < 3) {
        respond(['ok' => false, 'error' => 'El título del proyecto o pedido debe tener al menos 3 caracteres.'], 422);
    }

    $category = cleanText($data['category'] ?? 'Pedido Almacén', 60);
    if (!in_array($category, ALLOWED_CATEGORIES, true)) {
        $category = ALLOWED_CATEGORIES[0];
    }

    $sede = cleanText($data['sede'] ?? 'Sede Exposición (N23)', 60);
    if (!in_array($sede, ALLOWED_SEDES, true)) {
        $sede = ALLOWED_SEDES[0];
    }

    $status = cleanText($data['status'] ?? 'Pendiente', 40);
    if (!in_array($status, ALLOWED_STATUSES, true)) {
        $status = 'Pendiente';
    }

    $address = cleanText($data['address'] ?? '', 220);
    $materials = cleanText($data['materials'] ?? '', 1500);
    $notes = cleanText($data['notes'] ?? '', 1000);

    $rawAmount = str_replace(',', '.', (string) ($data['estimated_amount'] ?? '0'));
    $amount = is_numeric($rawAmount) ? max(0.0, round((float) $rawAmount, 2)) : 0.0;

    $targetDate = cleanText($data['target_date'] ?? '', 20);
    if ($targetDate !== '' && !preg_match('/^\d{4}-\d{2}-\d{2}$/', $targetDate)) {
        $targetDate = '';
    }

    return [
        'title'            => $title,
        'category'         => $category,
        'sede'             => $sede,
        'status'           => $status,
        'address'          => $address,
        'materials'        => $materials,
        'estimated_amount' => $amount,
        'target_date'      => $targetDate,
        'notes'            => $notes,
    ];
}

try {
    $pdo = getDb();
    $action = $_GET['action'] ?? '';
    $method = $_SERVER['REQUEST_METHOD'] ?? 'GET';

    switch ($action) {
        case 'health':
            respond(['ok' => true, 'engine' => 'php-sqlite']);

        case 'me':
            $user = getAuthenticatedUser($pdo);
            respond(['ok' => true, 'authenticated' => $user !== null, 'user' => $user]);

        case 'login':
            if ($method !== 'POST') {
                respond(['ok' => false, 'error' => 'Método no permitido.'], 405);
            }
            $body = getJsonBody();
            $email = strtolower(cleanText($body['email'] ?? '', 160));
            $password = (string) ($body['password'] ?? '');

            if (!filter_var($email, FILTER_VALIDATE_EMAIL) || $password === '') {
                respond(['ok' => false, 'error' => 'Introduce un correo electrónico y una contraseña válidos.'], 422);
            }

            $stmt = $pdo->prepare('SELECT * FROM users WHERE email = ?');
            $stmt->execute([$email]);
            $user = $stmt->fetch();

            if (!$user || !password_verify($password, $user['password_hash'])) {
                respond(['ok' => false, 'error' => 'Correo electrónico o contraseña incorrectos.'], 401);
            }

            session_regenerate_id(true);
            $_SESSION['portal_user_id'] = (int) $user['id'];
            unset($user['password_hash']);

            respond(['ok' => true, 'user' => $user, 'message' => 'Sesión iniciada correctamente.']);

        case 'register':
            if ($method !== 'POST') {
                respond(['ok' => false, 'error' => 'Método no permitido.'], 405);
            }
            $body = getJsonBody();
            $name = cleanText($body['name'] ?? '', 100);
            $company = cleanText($body['company'] ?? '', 120);
            $phone = cleanText($body['phone'] ?? '', 30);
            $email = strtolower(cleanText($body['email'] ?? '', 160));
            $password = (string) ($body['password'] ?? '');

            if (mb_strlen($name) < 2) {
                respond(['ok' => false, 'error' => 'Introduce tu nombre completo.'], 422);
            }
            if (!filter_var($email, FILTER_VALIDATE_EMAIL)) {
                respond(['ok' => false, 'error' => 'Introduce un correo electrónico válido.'], 422);
            }
            if (strlen($password) < 6) {
                respond(['ok' => false, 'error' => 'La contraseña debe tener al menos 6 caracteres.'], 422);
            }

            $existsStmt = $pdo->prepare('SELECT id FROM users WHERE email = ?');
            $existsStmt->execute([$email]);
            if ($existsStmt->fetch()) {
                respond(['ok' => false, 'error' => 'Ya existe una cuenta registrada con este correo electrónico.'], 409);
            }

            $stmt = $pdo->prepare(
                'INSERT INTO users (name, company, phone, email, password_hash, role) VALUES (?, ?, ?, ?, ?, ?)'
            );
            $stmt->execute([
                $name,
                $company,
                $phone,
                $email,
                password_hash($password, PASSWORD_DEFAULT),
                'cliente',
            ]);
            $newId = (int) $pdo->lastInsertId();

            session_regenerate_id(true);
            $_SESSION['portal_user_id'] = $newId;

            $user = getAuthenticatedUser($pdo);
            respond(['ok' => true, 'user' => $user, 'message' => 'Cuenta creada y sesión iniciada.'], 201);

        case 'logout':
            $_SESSION = [];
            if (ini_get('session.use_cookies')) {
                $params = session_get_cookie_params();
                setcookie(
                    session_name(),
                    '',
                    time() - 42000,
                    $params['path'],
                    $params['domain'],
                    $params['secure'],
                    $params['httponly']
                );
            }
            session_destroy();
            respond(['ok' => true, 'message' => 'Sesión cerrada correctamente.']);

        case 'profile':
            if ($method !== 'POST') {
                respond(['ok' => false, 'error' => 'Método no permitido.'], 405);
            }
            $user = requireAuth($pdo);
            $body = getJsonBody();

            $name = cleanText($body['name'] ?? $user['name'], 100);
            $company = cleanText($body['company'] ?? $user['company'], 120);
            $phone = cleanText($body['phone'] ?? $user['phone'], 30);
            $newPassword = (string) ($body['new_password'] ?? '');

            if (mb_strlen($name) < 2) {
                respond(['ok' => false, 'error' => 'El nombre debe tener al menos 2 caracteres.'], 422);
            }

            if ($newPassword !== '') {
                if (strlen($newPassword) < 6) {
                    respond(['ok' => false, 'error' => 'La nueva contraseña debe tener al menos 6 caracteres.'], 422);
                }
                $stmt = $pdo->prepare('UPDATE users SET name = ?, company = ?, phone = ?, password_hash = ? WHERE id = ?');
                $stmt->execute([$name, $company, $phone, password_hash($newPassword, PASSWORD_DEFAULT), (int) $user['id']]);
            } else {
                $stmt = $pdo->prepare('UPDATE users SET name = ?, company = ?, phone = ? WHERE id = ?');
                $stmt->execute([$name, $company, $phone, (int) $user['id']]);
            }

            respond(['ok' => true, 'user' => getAuthenticatedUser($pdo), 'message' => 'Perfil actualizado correctamente.']);

        case 'list':
            $user = requireAuth($pdo);
            $isAdmin = ($user['role'] === 'admin');

            $where = [];
            $params = [];

            if (!$isAdmin) {
                $where[] = 'r.user_id = ?';
                $params[] = (int) $user['id'];
            }

            $q = cleanText($_GET['q'] ?? '', 120);
            if ($q !== '') {
                $like = '%' . $q . '%';
                $where[] = '(r.reference LIKE ? OR r.title LIKE ? OR r.materials LIKE ? OR r.address LIKE ? OR r.notes LIKE ?)';
                array_push($params, $like, $like, $like, $like, $like);
            }

            $status = cleanText($_GET['status'] ?? '', 40);
            if ($status !== '' && $status !== 'all') {
                $where[] = 'r.status = ?';
                $params[] = $status;
            }

            $sede = cleanText($_GET['sede'] ?? '', 60);
            if ($sede !== '' && $sede !== 'all') {
                $where[] = 'r.sede = ?';
                $params[] = $sede;
            }

            $category = cleanText($_GET['category'] ?? '', 60);
            if ($category !== '' && $category !== 'all') {
                $where[] = 'r.category = ?';
                $params[] = $category;
            }

            $sql = 'SELECT r.*, u.name AS client_name, u.company AS client_company, u.email AS client_email
                    FROM portal_records r
                    JOIN users u ON u.id = r.user_id';
            if ($where) {
                $sql .= ' WHERE ' . implode(' AND ', $where);
            }
            $sql .= ' ORDER BY r.updated_at DESC, r.id DESC';

            $stmt = $pdo->prepare($sql);
            $stmt->execute($params);
            $records = $stmt->fetchAll();

            // Estadísticas globales de la cuenta (sin filtros de búsqueda)
            $statsSql = $isAdmin
                ? 'SELECT status, estimated_amount FROM portal_records'
                : 'SELECT status, estimated_amount FROM portal_records WHERE user_id = ?';
            $statsStmt = $pdo->prepare($statsSql);
            $statsStmt->execute($isAdmin ? [] : [(int) $user['id']]);
            $allRows = $statsStmt->fetchAll();

            $stats = [
                'total'       => count($allRows),
                'in_progress' => 0,
                'delivered'   => 0,
                'total_euros' => 0.0,
            ];

            foreach ($allRows as $row) {
                $stats['total_euros'] += (float) $row['estimated_amount'];
                if ($row['status'] === 'Entregado') {
                    $stats['delivered']++;
                } elseif (in_array($row['status'], ['Pendiente', 'En preparación', 'Listo para recoger'], true)) {
                    $stats['in_progress']++;
                }
            }
            $stats['total_euros'] = round($stats['total_euros'], 2);

            respond([
                'ok'      => true,
                'records' => $records,
                'stats'   => $stats,
            ]);

        case 'create':
            if ($method !== 'POST') {
                respond(['ok' => false, 'error' => 'Método no permitido.'], 405);
            }
            $user = requireAuth($pdo);
            $fields = validateRecordPayload(getJsonBody());
            $reference = generateReference($pdo);

            $stmt = $pdo->prepare("
                INSERT INTO portal_records
                    (user_id, reference, title, category, sede, status, address, materials, estimated_amount, target_date, notes, created_at, updated_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'), datetime('now'))
            ");
            $stmt->execute([
                (int) $user['id'],
                $reference,
                $fields['title'],
                $fields['category'],
                $fields['sede'],
                $fields['status'],
                $fields['address'],
                $fields['materials'],
                $fields['estimated_amount'],
                $fields['target_date'],
                $fields['notes'],
            ]);

            $newId = (int) $pdo->lastInsertId();
            $fetch = $pdo->prepare(
                'SELECT r.*, u.name AS client_name, u.company AS client_company, u.email AS client_email
                 FROM portal_records r JOIN users u ON u.id = r.user_id WHERE r.id = ?'
            );
            $fetch->execute([$newId]);

            respond([
                'ok'      => true,
                'record'  => $fetch->fetch(),
                'message' => "Registro {$reference} creado correctamente.",
            ], 201);

        case 'update':
            if ($method !== 'POST' && $method !== 'PUT') {
                respond(['ok' => false, 'error' => 'Método no permitido.'], 405);
            }
            $user = requireAuth($pdo);
            $body = getJsonBody();
            $id = (int) ($body['id'] ?? 0);

            if ($id <= 0) {
                respond(['ok' => false, 'error' => 'ID de registro no válido.'], 422);
            }

            $existingStmt = $pdo->prepare('SELECT * FROM portal_records WHERE id = ?');
            $existingStmt->execute([$id]);
            $existing = $existingStmt->fetch();

            if (!$existing) {
                respond(['ok' => false, 'error' => 'Registro no encontrado.'], 404);
            }
            if ($user['role'] !== 'admin' && (int) $existing['user_id'] !== (int) $user['id']) {
                respond(['ok' => false, 'error' => 'No tienes permiso para editar este registro.'], 403);
            }

            $fields = validateRecordPayload($body);
            $stmt = $pdo->prepare("
                UPDATE portal_records
                SET title = ?, category = ?, sede = ?, status = ?, address = ?, materials = ?,
                    estimated_amount = ?, target_date = ?, notes = ?, updated_at = datetime('now')
                WHERE id = ?
            ");
            $stmt->execute([
                $fields['title'],
                $fields['category'],
                $fields['sede'],
                $fields['status'],
                $fields['address'],
                $fields['materials'],
                $fields['estimated_amount'],
                $fields['target_date'],
                $fields['notes'],
                $id,
            ]);

            $fetch = $pdo->prepare(
                'SELECT r.*, u.name AS client_name, u.company AS client_company, u.email AS client_email
                 FROM portal_records r JOIN users u ON u.id = r.user_id WHERE r.id = ?'
            );
            $fetch->execute([$id]);

            respond([
                'ok'      => true,
                'record'  => $fetch->fetch(),
                'message' => "Registro {$existing['reference']} actualizado correctamente.",
            ]);

        case 'delete':
            if ($method !== 'POST' && $method !== 'DELETE') {
                respond(['ok' => false, 'error' => 'Método no permitido.'], 405);
            }
            $user = requireAuth($pdo);
            $body = getJsonBody();
            $id = (int) ($body['id'] ?? $_GET['id'] ?? 0);

            if ($id <= 0) {
                respond(['ok' => false, 'error' => 'ID de registro no válido.'], 422);
            }

            $existingStmt = $pdo->prepare('SELECT * FROM portal_records WHERE id = ?');
            $existingStmt->execute([$id]);
            $existing = $existingStmt->fetch();

            if (!$existing) {
                respond(['ok' => false, 'error' => 'Registro no encontrado.'], 404);
            }
            if ($user['role'] !== 'admin' && (int) $existing['user_id'] !== (int) $user['id']) {
                respond(['ok' => false, 'error' => 'No tienes permiso para eliminar este registro.'], 403);
            }

            $del = $pdo->prepare('DELETE FROM portal_records WHERE id = ?');
            $del->execute([$id]);

            respond([
                'ok'      => true,
                'message' => "Registro {$existing['reference']} eliminado correctamente.",
            ]);

        default:
            respond(['ok' => false, 'error' => 'Acción no reconocida.'], 400);
    }
} catch (Throwable $e) {
    respond([
        'ok'    => false,
        'error' => 'Error interno en el servidor del Portal de Clientes.',
    ], 500);
}
