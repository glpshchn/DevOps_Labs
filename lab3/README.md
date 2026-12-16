# Лабораторная работа № 3. CI/CD от тестов до развёртывания

## 1. Проверка окружения

Из корня проекта я проверил версии инструментов, авторизацию в GitHub CLI и команды, которые проект использует для проверки кода.

```bash
node --version
npm --version
docker --version
docker compose version
git --version
gh --version
gh api user --jq '.login'
ls -la .github/workflows/
cat backend/package.json | jq
```

| Инструмент | Версия |
|---|---|
| Node.js | 24.15.0 |
| npm | 11.12.1 |
| Docker | 29.4.0 |
| Docker Compose | 5.1.2 |
| Git | 2.39.3 |
| GitHub CLI | 2.92.0 |

GitHub API вернул логин `glpshchn`. В локальном каталоге `.github/workflows/` есть два файла — `bad.yml` и `ci.yml`. Версия Node.js на компьютере совпадает с версией в `ci.yml`.

В [backend/package.json](../backend/package.json) команда `npm run lint` проверяет синтаксис `server.js` и `board.js` через `node --check`. Команда `npm test` запускает встроенный тестовый модуль Node.js.

![Версии инструментов, авторизация GitHub CLI и команды проекта](terminal/environment.png)

## 2. Локальная проверка кода

Перед запуском GitHub Actions я повторил на компьютере команды из шага `Lint and tests` файла `ci.yml`.

```bash
node --check web/app.js
cd backend
npm ci --ignore-scripts
npm run lint
```

Команда `npm ci` установила 14 пакетов по файлу `package-lock.json`. npm проверил 15 пакетов и не обнаружил известных уязвимостей. Проверка синтаксиса `web/app.js`, `server.js` и `board.js` завершилась без ошибок.

![Установка зависимостей и проверка синтаксиса](terminal/syntax.png)

Затем из каталога `backend` я запустил тесты.

```bash
npm test
```

**Все 10 тестов прошли за 47,4 мс.** Пропущенных и отменённых тестов не было. Среди прочего я проверил, что API возвращает сохранённую запись при следующем запросе и отклоняет некорректные данные до обращения к базе.

![Журнал запросов и итог тестирования — 10 пройдено, 0 ошибок](terminal/tests.png)

В [тестах](../backend/board.test.js) есть проверки обработки ошибок. Для некорректного JSON ожидается код `400`, для слишком большого тела запроса — `413`. Тест `health depends on DB` имитирует сбой базы данных. Обработчик выводит `API error: Error` в журнал, а тест проверяет, что `/api/health` возвращает `503`.

## 3. Разбор исходного пайплайна Naive build

Из каталога `backend` я вернулся в корень проекта и посмотрел конфигурацию GitHub Actions и файл сборки образа.

```bash
cd ..
cat .github/workflows/bad.yml
cat backend/Dockerfile.bad
```

![Конфигурация Naive build и Dockerfile.bad](terminal/naive-build.png)

В `bad.yml` задан ручной запуск через `workflow_dispatch`. Главная проблема — параметр `continue-on-error: true` у шага установки зависимостей и тестирования. Если `npm test` завершится с ошибкой, GitHub Actions всё равно перейдёт к сборке образа. Это следует из конфигурации. На этом этапе я изучил файлы локально.

| Настройка | Последствие |
|---|---|
| `ubuntu-latest` без явной установки Node.js | Версия Node.js для тестов зависит от окружения раннера и может отличаться от версии в контейнере. |
| `npm install` без кеширования npm между запусками | При расхождении манифеста и lock-файла npm может обновить lock-файл. На новом раннере пакеты приходится загружать заново. |
| `COPY . .` перед установкой зависимостей в [Dockerfile.bad](../backend/Dockerfile.bad) | Изменение кода приводит к повторной установке зависимостей при пересборке с кешем. |
| Тег `board:latest` | По тегу нельзя определить коммит, из которого собран образ. |

После сборки задание заканчивается. В нём нет сканирования образа, публикации в реестр и проверки запущенного приложения.

## 4. Как устроен Board CI

Я просмотрел конфигурацию `ci.yml` по частям и сравнил её с `bad.yml`. В этом разделе описаны настройки. Результаты запусков нужно проверять отдельно в GitHub Actions.

### Запуск и тесты

```bash
sed -n '1,29p' .github/workflows/ci.yml
```

![Условия запуска Board CI, настройка Node.js и тесты](terminal/ci-tests.png)

Board CI запускается вручную или при отправке изменений в `main`, `demo/test` и `demo/scan`. Если изменились только файлы в `reports/` или корневой `README.md`, автоматический запуск пропускается. На выполнение задания отведено 25 минут.

| Что сравниваю | Naive build | Board CI |
|---|---|---|
| Окружение | `ubuntu-latest`, версия Node.js не задана | `ubuntu-24.04-arm`, Node.js 24.15.0 |
| Установка зависимостей | `npm install` | `npm ci --ignore-scripts`, кеш npm по `backend/package-lock.json` |
| Ошибка теста | Сборка продолжается из-за `continue-on-error` | Ошибка блокирует сборку |
| Тег образа | `board:latest` | SHA коммита |
| Проверка образа | Отсутствует | Trivy проверяет уровни HIGH и CRITICAL |
| Выпуск | Завершается сборкой | В `main` предусмотрены публикация, развёртывание и проверка API |

### Сборка и сканирование

```bash
sed -n '30,51p' .github/workflows/ci.yml
```

![Выбор Dockerfile, запуск Trivy и сохранение отчёта](terminal/ci-scan.png)

Для ветки `demo/scan` выбран `backend/Dockerfile.legacy`, для остальных веток — `backend/Dockerfile`. Trivy 0.70.0 записывает результаты в `scan.json`. Команда `jq` подсчитывает HIGH и CRITICAL отдельно и сохраняет итог в `counts.txt`.

Если найдена хотя бы одна CRITICAL, проверка `jq -e` завершается с ошибкой. HIGH сами по себе выпуск не блокируют. Если создан `counts.txt`, шаг Scan report загружает оба файла в артефакт `scan` даже при ошибке проверки.

### Публикация и проверка версии

```bash
sed -n '52,$p' .github/workflows/ci.yml
```

![Публикация в GHCR, запуск Compose и проверка версии](terminal/ci-release.png)

После успешных проверок в `main` шаг Publish использует `GITHUB_TOKEN` для входа в GHCR, отправляет образ в реестр и сохраняет его в архив. Docker Compose запускает сервисы на раннере GitHub Actions без повторной сборки. Затем Live check обращается к `/api/health` и проверяет, что `ok` истинно, а `version` совпадает с SHA текущего коммита. Так можно обнаружить запуск устаревшей версии приложения.

Шаг Delivery to Mac сохраняет `release.tar.gz` и `live.json` в артефакте `release` на пять дней. Для запуска на Mac архив нужно скачать отдельно.

## 5. Проверка реакции на ошибку теста

### Локальный запуск

От коммита `3e25990` из `origin/main` я создал ветку `demo/test` в отдельном рабочем каталоге. В него скопировал конфигурацию Board CI и добавил один тест с заведомо неверным утверждением. Основной рабочий каталог остался без изменений от этого эксперимента.

```bash
git fetch origin main
git worktree add --no-track -b demo/test ../DevOps_Labs-test origin/main
mkdir -p ../DevOps_Labs-test/.github/workflows
cp .github/workflows/ci.yml ../DevOps_Labs-test/.github/workflows/
cd ../DevOps_Labs-test
cat > backend/failure.test.js <<'EOF'
import test from 'node:test'
import assert from 'node:assert/strict'

test('intentional failure', () => {
  assert.equal(1, 2)
})
EOF
```

![Создание ветки demo/test и теста intentional failure](terminal/test-worktree.png)

```bash
git status --short --branch
cat backend/failure.test.js
node --test backend/failure.test.js
```

![Локальный запуск одного теста и ошибка ERR_ASSERTION](terminal/test-failure.png)

Я запустил только новый файл. Единственный тест завершился ошибкой `ERR_ASSERTION` в строке 5. Фактическое значение равно 1, ожидаемое — 2. Итог запуска — `pass 0`, `fail 1`. Теперь в журнале GitHub Actions можно проверить, возникла ли та же ошибка до сборки образа.

## 6. Остановка сборки в GitHub Actions

В ветке `demo/test` я отправил коммит `ee0e546` с конфигурацией Board CI и тестом `intentional failure`. При повторном вызове `git commit` Git сообщил, что рабочее дерево чистое, поскольку коммит уже был создан.

```bash
git add .github/workflows/ci.yml backend/failure.test.js
git commit -m "Демонстрация остановки CI при ошибке теста"
git push -u origin demo/test
gh run list --branch demo/test --limit 3
```

![Отправка demo/test и появление запуска Board CI по событию push](terminal/test-push.png)

Сразу после отправки список запусков был пуст. При повторном запросе в нём появился Board CI с событием `push`.

```bash
RUN_ID=$(gh run list --branch demo/test --limit 1 --json databaseId --jq '.[0].databaseId')
gh run watch "$RUN_ID"
gh run view "$RUN_ID"
```

![Задание release завершилось на Lint and tests, следующие этапы пропущены](terminal/test-run.png)

В [запуске Board CI № 49884698594](https://github.com/glpshchn/DevOps_Labs/actions/runs/49884698594) задание `release` завершилось за 10 секунд со статусом `failure`. Получение кода и установка Node.js прошли успешно. Шаг `Lint and tests` вернул код 1. GitHub Actions пропустил `Build` и `Trivy gate`, поэтому образ не собирался и отчёт сканирования не создавался.

Именно пропуск `Build` показывает, что ошибка остановила сборку. Публикация и развёртывание в любом случае разрешены только для `main`.

## 7. Причина сбоя в GitHub Actions

Чтобы выяснить, какая проверка остановила сборку, я открыл последние 35 строк журнала шага `Lint and tests`.

```bash
gh run view 49884698594 --log-failed | tail -35
```

![Журнал GitHub Actions с итогом 11 тестов и ошибкой сравнения 1 !== 2](terminal/test-log.png)

На раннере прошли все 10 штатных тестов. Единственным из 11 тестов, завершившимся с ошибкой, оказался `intentional failure`. Журнал указывает на `backend/failure.test.js:5:10` и показывает ту же ошибку, что и при локальном запуске — `ERR_ASSERTION`, `1 !== 2`. Таким образом, добавленный тест остановил пайплайн до сборки Docker-образа.

## 8. Подготовка проверки образа с помощью Trivy

Я создал ветку `demo/scan` от того же коммита `3e25990` в `origin/main`. Так в эксперимент не попал падающий тест из `demo/test`. В отдельный рабочий каталог скопировал конфигурацию Board CI и `Dockerfile.legacy`.

```bash
cd ../DevOps_Labs
git worktree add --no-track -b demo/scan ../DevOps_Labs-scan origin/main
mkdir -p ../DevOps_Labs-scan/.github/workflows
cp .github/workflows/ci.yml ../DevOps_Labs-scan/.github/workflows/
cp backend/Dockerfile.legacy ../DevOps_Labs-scan/backend/
cd ../DevOps_Labs-scan
git status --short --branch
cat backend/Dockerfile.legacy
grep -A 9 'name: Trivy gate' .github/workflows/ci.yml
```

![Ветка demo/scan, базовый образ Node.js 20.11.0 и условие проверки Trivy](terminal/scan-setup.png)

Для этой ветки шаг Build выбирает базовый образ `node:20.11.0-bookworm`. Trivy учитывает находки уровней HIGH и CRITICAL. Проверка `jq -e` требует, чтобы число CRITICAL равнялось нулю. Чтобы отличить срабатывание этого условия от ошибки самого сканера, после запуска нужно сопоставить статус шага Trivy gate со счётчиками в `counts.txt`.

## 9. Запуск Board CI в ветке demo/scan

В коммит `e3fa367` вошли два файла — конфигурация пайплайна и Dockerfile для эксперимента.

```bash
git add .github/workflows/ci.yml backend/Dockerfile.legacy
git commit -m "Проверка Trivy на устаревшем Docker-образе"
git push -u origin demo/scan
gh run list --branch demo/scan --limit 3
```

![Отправка коммита e3fa367 и запуск Board CI](terminal/scan-push.png)

После отправки ветки `demo/scan` я проверил [запуск № 49886006769](https://github.com/glpshchn/DevOps_Labs/actions/runs/49886006769) через GitHub CLI.

```bash
RUN_ID=$(gh run list --branch demo/scan --limit 1 --json databaseId --jq '.[0].databaseId')
gh run watch "$RUN_ID"
gh run view "$RUN_ID"
```

Задание `release` заняло одну минуту. На этот раз тесты прошли, и Docker собрал образ. Шаг `Trivy gate` завершился с кодом 1. Несмотря на ошибку, шаг `Scan report` выполнился успешно, и в списке артефактов появился `scan`. Это позволило сохранить результаты для разбора причины сбоя.

![Ошибка Trivy gate и успешное сохранение артефакта scan](terminal/scan-run.png)

Публикация, развёртывание, проверка API и подготовка архива релиза были пропущены. Для ветки `demo/scan` эти шаги отключены условием запуска только из `main`.

## 10. Проверка результатов Trivy

Я скачал артефакт `scan` во временный каталог и открыл сводку из `counts.txt`.

```bash
SCAN_DIR=$(mktemp -d)
gh run download 49886006769 -n scan -D "$SCAN_DIR"
ls -lh "$SCAN_DIR"
cat "$SCAN_DIR/counts.txt"
```

![Файлы scan.json и counts.txt с результатами сканирования](terminal/scan-counts.png)

В отчёте по образу на базе `node:20.11.0-bookworm` было 3 591 срабатывание уровня HIGH и 252 уровня CRITICAL. Счётчики отражают число записей в отчёте. Один и тот же идентификатор CVE может встречаться у нескольких пакетов.

Шаг `Trivy gate` требует нулевого числа CRITICAL. При 252 таких записях условие `length == 0` оказалось ложным, и `jq -e` вернул код 1. Так я установил причину сбоя и подтвердил, что отчёт доступен даже после неудачной проверки.

## 11. Подготовка релиза с основным Dockerfile

Я обновил сведения о ветке `main` на GitHub и создал от коммита `3e25990` отдельную рабочую копию в ветке `lab3-release`. Основной Dockerfile уже был в этом коммите. Я добавил два файла GitHub Actions и `Dockerfile.legacy` для воспроизведения эксперимента со сканером.

```bash
cd ../DevOps_Labs
git fetch origin main
git worktree add --no-track -b lab3-release ../DevOps_Labs-release origin/main
mkdir -p ../DevOps_Labs-release/.github/workflows
cp .github/workflows/{ci.yml,bad.yml} ../DevOps_Labs-release/.github/workflows/
cp backend/Dockerfile.legacy ../DevOps_Labs-release/backend/
cd ../DevOps_Labs-release
git status --short --branch
cat backend/Dockerfile
ls -la .github/workflows/
```

![Рабочая копия для релиза, основной Dockerfile и два файла GitHub Actions](terminal/release-setup.png)

При отправке в `main` автоматически запускается Board CI. Он выбирает `backend/Dockerfile` на базе `node:24.15.0-alpine3.23`. На первом этапе сборки устанавливаются зависимости для запуска приложения. На втором этапе обновляются пакеты Alpine, удаляются npm и Yarn, копируются зависимости и код приложения. Процесс работает от пользователя `node`, а Docker проверяет доступность `/api/health`.

Вариант `Dockerfile.legacy` используется только в `demo/scan`. Для запуска Naive build требуется ручной вызов.

## 12. Успешный запуск Board CI в main

Из рабочей копии `lab3-release` я отправил [коммит eada785](https://github.com/glpshchn/DevOps_Labs/commit/eada78573d9fd00ced4aed1208bfce13579cf181) в удалённую ветку `main`. В списке запусков появился Board CI с событием `push`.

```bash
git add .github/workflows/ci.yml .github/workflows/bad.yml backend/Dockerfile.legacy
git commit -m "Лабораторная № 3 — CI/CD, Trivy, публикация в GHCR и развёртывание"
git push origin HEAD:main
gh run list --branch main --limit 3
```

![Отправка коммита eada785 в main и запуск Board CI](terminal/release-push.png)

Чтобы проверить именно этот коммит, я отфильтровал запуски по полному SHA.

```bash
RUN_ID=$(gh run list --branch main --commit "$(git rev-parse HEAD)" --limit 1 --json databaseId --jq '.[0].databaseId')
gh run watch "$RUN_ID"
gh run view "$RUN_ID"
```

![Статус success в main, время задания release и артефакты scan и release](terminal/release-run.png)

В [запуске № 49887166620](https://github.com/glpshchn/DevOps_Labs/actions/runs/49887166620) задание `release` завершилось успешно за 1 минуту 32 секунды. В списке артефактов появились `scan` и `release`. GitHub предупредил о переходе отдельных действий с Node.js 20 на Node.js 24. Предупреждение не помешало выполнению задания.

## 13. Проверка этапов релиза и сравнение отчётов Trivy

Я открыл [задание release](https://github.com/glpshchn/DevOps_Labs/actions/runs/49887166620/job/153738114425), чтобы проверить результат каждого шага.

```bash
gh run view --job 153738114425
```

![Все шаги задания release успешно завершены](terminal/release-steps.png)

После тестов, сборки и проверки Trivy пайплайн опубликовал образ в GHCR и запустил сервисы на раннере GitHub Actions. Шаг Live check подтвердил, что API отвечает и возвращает версию текущего коммита. На шаге Delivery to Mac пайплайн подготовил артефакт для скачивания.

Для сравнения я скачал отчёт из ветки `main` в отдельный каталог. В переменной `SCAN_DIR` сохранился путь к отчёту из `demo/scan`.

```bash
GOOD_SCAN=$(mktemp -d)
gh run download 49887166620 -n scan -D "$GOOD_SCAN"
echo "Старый образ"
cat "$SCAN_DIR/counts.txt"
echo "Исправленный образ"
cat "$GOOD_SCAN/counts.txt"
```

![Сравнение счётчиков HIGH и CRITICAL для двух образов](terminal/scan-comparison.png)

| Ветка | Базовый образ | HIGH | CRITICAL | Trivy gate |
|---|---|---:|---:|---|
| `demo/scan` | `node:20.11.0-bookworm` | 3 591 | 252 | Ошибка |
| `main` | `node:24.15.0-alpine3.23` | 0 | 0 | Пройден |

В основном образе Trivy не обнаружил уязвимостей двух проверяемых уровней. При нулевом числе CRITICAL условие публикации выполнено. Остальные уровни серьёзности в эту проверку не входили.

## 14. Получение релиза на Mac

Я скачал артефакт `release` из того же запуска Board CI, для которого проверил результаты Trivy. В архиве релиза находились образ Docker и сохранённый ответ API с раннера.

```bash
RELEASE_DIR=$(mktemp -d)
gh run download 49887166620 -n release -D "$RELEASE_DIR"
ls -lh "$RELEASE_DIR"
cat "$RELEASE_DIR/live.json" | jq
git rev-parse HEAD
```

![Скачанный артефакт, ответ API с раннера и SHA коммита](terminal/release-download.png)

В файле `live.json` экземпляр A вернул `ok: true`. Поле `version` совпало с результатом `git rev-parse HEAD` в рабочей копии релиза — `eada78573d9fd00ced4aed1208bfce13579cf181`.

```bash
docker load -i "$RELEASE_DIR/release.tar.gz"
docker images --filter "reference=ghcr.io/glpshchn/devops_labs/board:*"
```

![Загрузка образа из release.tar.gz и проверка его тега в Docker](terminal/release-load.png)

Docker загрузил образ с локальным идентификатором `854fa3202957`. Тег образа `ghcr.io/glpshchn/devops_labs/board` совпал с полным SHA коммита. Образ готов к запуску без повторной сборки.

## 15. Локальное развёртывание без повторной сборки

В каталоге релиза я сохранил SHA коммита в переменной `VERSION` и использовал его как тег образа в `BOARD_IMAGE`. Затем вернулся в основной каталог проекта, где уже были настроены параметры подключения к PostgreSQL и сертификаты nginx.

```bash
export VERSION=$(git rev-parse HEAD)
export BOARD_IMAGE="ghcr.io/glpshchn/devops_labs/board:$VERSION"
cd ../DevOps_Labs
echo "$VERSION"
echo "$BOARD_IMAGE"
docker compose up -d --no-build --wait --wait-timeout 140
```

![Выбор образа по SHA и запуск четырёх сервисов без сборки](terminal/local-deploy.png)

Параметр `--no-build` отключил сборку, а `--wait` позволил дождаться готовности сервисов. Все четыре контейнера прошли проверки работоспособности. Затем я проверил, какой образ используют оба экземпляра приложения, и запросил версию через nginx.

```bash
docker compose ps --format 'table {{.Service}}\t{{.Image}}\t{{.Status}}'
curl -ksS --resolve board.test:443:127.0.0.1 \
  https://board.test/api/health | jq
echo "$VERSION"
```

![Статусы сервисов, теги api и spare и совпадение версии API с VERSION](terminal/local-health.png)

Сервисы `api` и `spare` используют один образ с тегом `eada78573d9fd00ced4aed1208bfce13579cf181`. На запрос ответил экземпляр A. Он вернул `ok: true`, а его поле `version` совпало с переменной `VERSION` и версией из файла `live.json`, полученного с раннера.

## Вывод

Я проверил три сценария работы Board CI.

| Ветка | Результат | Что подтвердил эксперимент |
|---|---|---|
| [demo/test](https://github.com/glpshchn/DevOps_Labs/actions/runs/49884698594) | 10 тестов прошли, 1 упал | Ошибка теста остановила сборку образа. |
| [demo/scan](https://github.com/glpshchn/DevOps_Labs/actions/runs/49886006769) | 3 591 HIGH, 252 CRITICAL | Проверка образа завершилась ошибкой, отчёт сохранился. |
| [main](https://github.com/glpshchn/DevOps_Labs/actions/runs/49887166620) | 0 HIGH, 0 CRITICAL | Образ опубликован в GHCR и проверен на раннере. На Mac я запустил его из артефакта без пересборки. |

В [Naive build](../.github/workflows/bad.yml) параметр `continue-on-error` разрешает сборку после ошибки тестов. В [Board CI](../.github/workflows/ci.yml) сборка начинается только после успешного прохождения тестов. Для выпуска из `main` также требуется пройти проверку Trivy. По SHA коммита я проследил путь версии от сборки в GitHub Actions до ответа локального API.
