<?php
/**
 * unPOINT traffic counter: visitors and downloads, for a web space with PHP (cPanel and the like).
 *
 *   stats.php?hit=1        called by the app when it opens: counts the visit
 *   stats.php?dl=NAME      counts a download, then sends the file NAME from the folder "downloads" next to this file
 *   stats.php              the numbers, behind a password (the first visit asks you to choose one)
 *
 * Everything is kept in the folder "stats-data" next to this file, which the script closes to the web.
 * No IP address is stored: a visitor is recognised for one day by a scrambled value that cannot be turned back
 * into an address, and that changes every day. No cookie is set for visitors, only for you when you log in.
 * To choose a new password, delete stats-data/password.txt on the server and open stats.php again.
 */
declare(strict_types=1);

$DATA = __DIR__ . '/stats-data';
$DOWNLOADS = __DIR__ . '/downloads';
$KEEP_DAYS = 730; // days of history kept

if (!is_dir($DATA)) { @mkdir($DATA, 0700, true); }
if (!is_file("$DATA/.htaccess")) { @file_put_contents("$DATA/.htaccess", "Require all denied\nDeny from all\n"); }
if (!is_file("$DATA/index.html")) { @file_put_contents("$DATA/index.html", ''); }

/** reads the counts, lets $change alter them, and writes them back; one request at a time */
function counts(string $data, ?callable $change = null): array {
    $f = @fopen("$data/counts.json", 'c+');
    if (!$f) { return ['days' => []]; }
    flock($f, $change ? LOCK_EX : LOCK_SH);
    $raw = stream_get_contents($f);
    $c = json_decode($raw ?: '', true);
    if (!is_array($c) || !isset($c['days']) || !is_array($c['days'])) { $c = ['days' => []]; }
    if ($change) {
        $change($c);
        ftruncate($f, 0);
        rewind($f);
        fwrite($f, json_encode($c));
        fflush($f);
    }
    flock($f, LOCK_UN);
    fclose($f);
    return $c;
}

function isBot(): bool {
    $ua = $_SERVER['HTTP_USER_AGENT'] ?? '';
    return $ua === '' || preg_match('/bot|crawl|spider|slurp|preview|monitor|curl|wget|python|headless|facebookexternalhit/i', $ua) === 1;
}

/** has this visitor been seen today? (remembers them if not) */
function seenToday(string $data, string $day, string $what): bool {
    $saltFile = "$data/salt-$day.txt";
    if (!is_file($saltFile)) {
        @file_put_contents($saltFile, bin2hex(random_bytes(16)), LOCK_EX);
        // yesterday's values are of no use any more
        foreach (glob("$data/salt-*.txt") ?: [] as $old) { if ($old !== $saltFile) { @unlink($old); } }
        foreach (glob("$data/seen-*.txt") ?: [] as $old) { if (strpos($old, "seen-$day") === false) { @unlink($old); } }
    }
    $salt = (string)@file_get_contents($saltFile);
    $id = substr(hash('sha256', $salt . '|' . ($_SERVER['REMOTE_ADDR'] ?? '') . '|' . ($_SERVER['HTTP_USER_AGENT'] ?? '') . '|' . $what), 0, 20);
    $seenFile = "$data/seen-$day.txt";
    $f = @fopen($seenFile, 'c+');
    if (!$f) { return false; }
    flock($f, LOCK_EX);
    $all = stream_get_contents($f) ?: '';
    $seen = strpos($all, $id) !== false;
    if (!$seen) { fseek($f, 0, SEEK_END); fwrite($f, $id . "\n"); }
    flock($f, LOCK_UN);
    fclose($f);
    return $seen;
}

function day(array &$c, string $day, int $keep): void {
    if (!isset($c['days'][$day])) { $c['days'][$day] = ['visitors' => 0, 'opens' => 0, 'downloads' => []]; }
    if (count($c['days']) > $keep) { ksort($c['days']); $c['days'] = array_slice($c['days'], -$keep, null, true); }
}

$today = gmdate('Y-m-d');

/* ---------- a visit ---------- */
if (isset($_GET['hit'])) {
    header('Cache-Control: no-store');
    if (!isBot()) {
        $new = !seenToday($DATA, $today, 'visit');
        counts($DATA, function (array &$c) use ($today, $new, $KEEP_DAYS) {
            day($c, $today, $KEEP_DAYS);
            $c['days'][$today]['opens']++;
            if ($new) { $c['days'][$today]['visitors']++; }
        });
    }
    http_response_code(204);
    exit;
}

/* ---------- a download ---------- */
if (isset($_GET['dl'])) {
    $name = basename((string)$_GET['dl']);
    $path = "$DOWNLOADS/$name";
    if ($name === '' || $name[0] === '.' || !is_file($path) || preg_match('/\.(php\d?|phtml|htaccess)$/i', $name)) {
        http_response_code(404);
        header('Content-Type: text/plain; charset=utf-8');
        echo 'No such download.';
        exit;
    }
    // a download taken in pieces (or again on the same day by the same person) counts once
    if (!isBot() && !seenToday($DATA, $today, "dl:$name")) {
        counts($DATA, function (array &$c) use ($today, $name, $KEEP_DAYS) {
            day($c, $today, $KEEP_DAYS);
            $c['days'][$today]['downloads'][$name] = ($c['days'][$today]['downloads'][$name] ?? 0) + 1;
        });
    }
    header('Cache-Control: no-store');
    header('Location: downloads/' . rawurlencode($name), true, 302);
    exit;
}

/* ---------- the numbers (password) ---------- */
session_name('unpoint_stats');
session_set_cookie_params(['httponly' => true, 'samesite' => 'Strict', 'secure' => !empty($_SERVER['HTTPS']) && $_SERVER['HTTPS'] !== 'off']);
session_start();
header('Cache-Control: no-store');
header('X-Robots-Tag: noindex');
$pwFile = "$DATA/password.txt";
$h = fn(string $s): string => htmlspecialchars($s, ENT_QUOTES, 'UTF-8');
$note = '';

if (!is_writable($DATA)) { $note = 'The folder "stats-data" cannot be written. In cPanel\'s File Manager give it the permissions 755 (or 775).'; }

if ($_SERVER['REQUEST_METHOD'] === 'POST') {
    $pw = (string)($_POST['pw'] ?? '');
    if (isset($_POST['logout'])) {
        $_SESSION = [];
        session_destroy();
        header('Location: stats.php');
        exit;
    } elseif (!is_file($pwFile)) {
        if (strlen($pw) < 8) { $note = 'Choose a password of at least 8 characters.'; }
        elseif ($pw !== (string)($_POST['pw2'] ?? '')) { $note = 'The two passwords are not the same.'; }
        elseif (@file_put_contents($pwFile, password_hash($pw, PASSWORD_DEFAULT), LOCK_EX) === false) { $note = 'The password could not be saved (the folder "stats-data" cannot be written).'; }
        else { session_regenerate_id(true); $_SESSION['ok'] = true; header('Location: stats.php'); exit; }
    } else {
        sleep(1); // slows down guessing
        if (password_verify($pw, trim((string)@file_get_contents($pwFile)))) { session_regenerate_id(true); $_SESSION['ok'] = true; header('Location: stats.php'); exit; }
        $note = 'Wrong password.';
    }
}

$css = 'body{font:14px/1.5 ui-monospace,Menlo,monospace;background:#111;color:#eee;max-width:760px;margin:40px auto;padding:0 16px}'
     . 'h1{font-size:18px}h2{font-size:14px;margin-top:28px;color:#aaa;text-transform:uppercase;letter-spacing:.08em}'
     . 'table{border-collapse:collapse;width:100%}td,th{padding:4px 10px;border-bottom:1px solid #333;text-align:right}td:first-child,th:first-child{text-align:left}'
     . 'input,button{font:inherit;padding:6px 10px;background:#222;color:#eee;border:1px solid #555}button{cursor:pointer}'
     . '.big{display:flex;gap:28px;flex-wrap:wrap}.big div{min-width:120px}.big b{display:block;font-size:26px}.note{color:#ff8a8a}form{margin:12px 0}';
echo '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>unPOINT traffic</title><style>' . $css . '</style></head><body><h1>unPOINT traffic</h1>';
if ($note !== '') { echo '<p class="note">' . $h($note) . '</p>'; }

if (!is_file($pwFile)) {
    echo '<p>First visit: choose the password that protects this page.</p>'
       . '<form method="post"><p><input type="password" name="pw" placeholder="password" autofocus required minlength="8"></p>'
       . '<p><input type="password" name="pw2" placeholder="the same again" required minlength="8"></p><p><button>Set password</button></p></form></body></html>';
    exit;
}
if (empty($_SESSION['ok'])) {
    echo '<form method="post"><input type="password" name="pw" placeholder="password" autofocus required> <button>Log in</button></form></body></html>';
    exit;
}

$c = counts($DATA);
$days = $c['days'];
krsort($days);
$sum = function (array $days, int $n) use ($today): array {
    $from = gmdate('Y-m-d', time() - ($n - 1) * 86400);
    $v = 0; $o = 0; $d = 0;
    foreach ($days as $k => $x) {
        if ($n > 0 && ($k < $from || $k > $today)) { continue; }
        $v += (int)($x['visitors'] ?? 0);
        $o += (int)($x['opens'] ?? 0);
        $d += array_sum($x['downloads'] ?? []);
    }
    return [$v, $o, $d];
};
[$tv, $to, $td] = $sum($days, 1);
[$wv, $wo, $wd] = $sum($days, 7);
[$mv, $mo, $md] = $sum($days, 30);
[$av, $ao, $ad] = $sum($days, 0);
echo '<h2>Visitors (one person counts once a day)</h2><div class="big">'
   . "<div><b>$tv</b>today</div><div><b>$wv</b>last 7 days</div><div><b>$mv</b>last 30 days</div><div><b>$av</b>all time</div></div>";
echo '<h2>Downloads</h2><div class="big">'
   . "<div><b>$td</b>today</div><div><b>$wd</b>last 7 days</div><div><b>$md</b>last 30 days</div><div><b>$ad</b>all time</div></div>";

$files = [];
foreach ($days as $x) { foreach (($x['downloads'] ?? []) as $name => $n) { $files[$name] = ($files[$name] ?? 0) + (int)$n; } }
arsort($files);
if ($files) {
    echo '<h2>Downloads by file</h2><table><tr><th>file</th><th>downloads</th></tr>';
    foreach ($files as $name => $n) { echo '<tr><td>' . $h((string)$name) . "</td><td>$n</td></tr>"; }
    echo '</table>';
}
echo '<h2>By day (UTC), last 60 days with traffic</h2><table><tr><th>day</th><th>visitors</th><th>times opened</th><th>downloads</th></tr>';
$shown = 0;
foreach ($days as $k => $x) {
    if ($shown++ >= 60) { break; }
    echo '<tr><td>' . $h((string)$k) . '</td><td>' . (int)($x['visitors'] ?? 0) . '</td><td>' . (int)($x['opens'] ?? 0) . '</td><td>' . array_sum($x['downloads'] ?? []) . '</td></tr>';
}
if (!$days) { echo '<tr><td colspan="4">nothing counted yet</td></tr>'; }
echo '</table><p style="color:#888">Download links must go through this page to be counted: <code>stats.php?dl=NAME</code>, with the file in the folder <code>downloads</code>. Search engines and other robots are not counted.</p>'
   . '<form method="post"><button name="logout" value="1">Log out</button></form></body></html>';
