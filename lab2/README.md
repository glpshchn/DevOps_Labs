# Лабораторная работа № 2. Сборка Docker-образов и Docker Compose

## Подготовка двух вариантов Dockerfile

Я сравнил два способа упаковки одного приложения на Node.js. Затем проверил, как Docker Compose запускает сервисы, где PostgreSQL хранит данные и какие контейнеры могут подключиться к базе.

```bash
ls -la backend/
cat backend/Dockerfile.bad
```

В первом варианте команда `COPY . .` копирует весь доступный контекст перед `npm install`. В образе остаются тесты и дополнительные утилиты. Пользователь для запуска приложения явно не задан.

![Содержимое backend и одностадийный Dockerfile](terminal/dockerfile-bad.png)

```bash
cat backend/Dockerfile
cat backend/.dockerignore
```

Во втором варианте команда `npm ci --omit=dev` устанавливает зависимости по lock-файлу на отдельном этапе. В итоговый образ из этого этапа попадает только каталог `node_modules`. Docker копирует код приложения отдельно и запускает его от пользователя `node`. Файл [.dockerignore](../backend/.dockerignore) исключает из контекста обеих сборок локальный каталог зависимостей, файлы окружения, каталог Git и логи.

![Многостадийный Dockerfile и исключения из контекста](terminal/dockerfile-good.png)

## Сравнение сборок без кеша

Для одного API я собрал два образа на базе Node.js 24.15.0 Alpine 3.23. Время измерял по строке `real` утилиты `/usr/bin/time`. В таблице приведён последний успешный запуск каждого варианта.

| Вариант | Установка зависимостей | Полное время |
|---|---:|---:|
| [Одностадийный](../backend/Dockerfile.bad) | npm install — 29,8 с | 78,27 с |
| [Многостадийный](../backend/Dockerfile) | npm ci — 3,9 с | 11,56 с |

### Одностадийная сборка

```bash
/usr/bin/time -p docker build --no-cache -f backend/Dockerfile.bad -t lab2-bad:latest backend/
```

Установка Git, curl и Bash заняла 45,4 с. После копирования исходного кода Docker выполнил установку зависимостей.

![Сборка lab2-bad без кеша за 78,27 с](terminal/build-bad.png)

### Многостадийная сборка

```bash
/usr/bin/time -p docker build --no-cache -f backend/Dockerfile -t lab2-good:latest backend/
```

На этапе `deps` Docker установил зависимости по lock-файлу. В итоговый образ скопированы каталог зависимостей и файлы приложения.

![Сборка lab2-good без кеша за 11,56 с](terminal/build-good.png)

В этой паре замеров многостадийная сборка заняла на 66,71 с меньше. Время заметно менялось между запусками, поэтому по одной паре нельзя судить о типичном ускорении. Для проверки кеширования нужен отдельный эксперимент с изменением исходного кода.

## Сравнение готовых образов

Я проверил размер образов, пользователя внутри каждого контейнера и доступность четырёх утилит. Для этого запускал временные контейнеры с флагом `--rm`.

```bash
docker images lab2-bad
docker run --rm lab2-bad:latest whoami
docker run --rm lab2-bad:latest sh -c 'which git curl bash npm'
```

![Пользователь root и пути к утилитам в первом образе](terminal/inspect-bad.png)

```bash
docker images --filter "reference=lab2-*"
docker run --rm lab2-good:latest whoami
docker run --rm lab2-good:latest sh -c 'for cmd in git curl bash npm; do command -v "$cmd" || echo "$cmd not installed"; done'
docker inspect --format='{{json .Config.Healthcheck}}' lab2-good:latest | jq
```

![Сравнение размеров, пользователь node и параметры проверки состояния](terminal/inspect-good.png)

| Показатель | lab2-bad | lab2-good |
|---|---:|---:|
| Место на диске (Disk Usage) | 257 МБ | 240 МБ |
| Размер содержимого (Content Size) | 66 МБ | 62,1 МБ |
| Пользователь | `root` | `node` |
| git, curl, bash, npm | Все доступны | Все отсутствуют в PATH |
| HEALTHCHECK | Не задан в Dockerfile | Запрос к `/api/health` |

По столбцу Disk Usage второй образ меньше на 17 МБ (6,6 %). В нём Docker проверяет состояние API каждые 5 секунд. На один запрос отводится 4 секунды. После пяти неудачных проверок подряд контейнер получает статус `unhealthy`.

## Проверка кеширования после изменения server.js

Я скопировал файлы во временный каталог, собрал оба образа и добавил комментарий только в копию `server.js`. Файлы зависимостей остались прежними.

```bash
LAB_TMP=$(mktemp -d)
cp backend/{Dockerfile,Dockerfile.bad,.dockerignore,*.js,package*.json} "$LAB_TMP/"
docker build -q -f "$LAB_TMP/Dockerfile.bad" -t lab2-bad:cache "$LAB_TMP"
docker build -q -f "$LAB_TMP/Dockerfile" -t lab2-good:cache "$LAB_TMP"
echo "// Cache test $(date +%s)" >> "$LAB_TMP/server.js"
tail -3 "$LAB_TMP/server.js"
```

![Подготовка кеша и изменение копии server.js](terminal/cache-setup.png)

### Повторная сборка lab2-bad

```bash
/usr/bin/time -p docker build -f "$LAB_TMP/Dockerfile.bad" -t lab2-bad:cache "$LAB_TMP"
```

Docker взял из кеша установку системных пакетов и настройку рабочего каталога. Изменение `server.js` затронуло слой `COPY . .`, поэтому следующая команда `npm install` выполнилась заново и заняла 2,7 с.

![Повторное выполнение npm install и полное время 5,29 с](terminal/cache-bad.png)

### Повторная сборка lab2-good

```bash
/usr/bin/time -p docker build -f "$LAB_TMP/Dockerfile" -t lab2-good:cache "$LAB_TMP"
```

На этапе `deps` перед установкой зависимостей копируются только `package.json` и `package-lock.json`. Оба файла остались прежними, поэтому у `npm ci` видна отметка `CACHED`. Docker повторно выполнил только заключительное копирование файлов приложения.

![Кеширование npm ci и полное время 1,53 с](terminal/cache-good.png)

| Образ | Установка зависимостей | Время по real |
|---|---|---:|
| `lab2-bad:cache` | Повторная установка | 5,29 с |
| `lab2-good:cache` | Из кеша | 1,53 с |

В этом эксперименте многостадийная сборка заняла на **3,76 с меньше**. Ускорение в 3,46 раза связано в том числе с порядком инструкций. Когда исходники копируются после установки зависимостей, правка кода сохраняет кеш установки.

## Сервисы, сети и том Docker Compose

Я проверил состав проекта и состояние уже запущенных контейнеров.

```bash
docker compose config --services
docker compose config --networks
docker compose config --volumes
docker compose ps --format 'table {{.Service}}\t{{.Image}}\t{{.Status}}'
```

Все четыре контейнера работали около трёх часов и имели статус `healthy`. Состав сетей сверил с [compose.yaml](../compose.yaml).

| Сервис | Назначение | Образ | Сети |
|---|---|---|---|
| `web` | Nginx принимает запросы и передаёт их API | `nginx:1.28.0-alpine` | `front` |
| `api`, `spare` | Два экземпляра приложения | `oops-board:local` | `front`, `data` |
| `db` | PostgreSQL хранит записи | `postgres:16.8-alpine` | `data` |

У Nginx и PostgreSQL нет общей сети. Оба экземпляра API подключены к внутренней сети `data` и к сети `front`. Для хранения данных PostgreSQL в конфигурации указан именованный том `board-data`, подключённый к `/var/lib/postgresql/data`.

![Сервисы, сети, том и состояние четырёх контейнеров](terminal/compose-status.png)

## Повторный запуск приложения

Сначала я остановил проект. Compose удалил четыре контейнера и две сети. Флаг `-v` я не использовал, чтобы сохранить именованный том PostgreSQL.

```bash
docker compose down
```

![Удаление контейнеров и сетей проекта](terminal/compose-down.png)

Затем я запустил проект в фоновом режиме со сборкой образа и ожиданием готовности сервисов.

```bash
docker compose up -d --build --wait
```

BuildKit завершил все 17 шагов за 5,6 с. Compose заново создал сети `data` и `front` и дождался успешных проверок всех четырёх контейнеров.

![Сборка образа и запуск четырёх контейнеров](terminal/compose-up.png)

После запуска я проверил состояние контейнеров и отправил HTTPS-запрос через Nginx.

```bash
docker compose ps --format 'table {{.Service}}\t{{.Image}}\t{{.Status}}'
curl -ki --resolve board.test:443:127.0.0.1 https://board.test/api/health
```

Все четыре контейнера имели статус `healthy`. Запрос к `/api/health` вернул `200 OK` и `{"ok":true,"instance":"A","version":"local"}`. Заголовок `X-Instance-ID: A` совпал со значением `instance` в теле ответа.

![Статусы сервисов и ответ экземпляра A через Nginx](terminal/compose-health.png)

## Проверка сохранности данных PostgreSQL

### До пересоздания контейнера

Я добавил запись через API и проверил содержимое таблицы `excuses` напрямую через `psql`.

```bash
curl -ki --resolve board.test:443:127.0.0.1 \
  -H "Content-Type: application/json" \
  -d '{"reason":"опоздал потому что пересобирал докер"}' \
  https://board.test/api
docker compose exec db psql -U board -d board \
  -c "SELECT * FROM excuses ORDER BY id DESC LIMIT 5;"
```

Запрос обработал экземпляр B. API вернул `201 Created` и присвоил записи идентификатор `2`. В PostgreSQL я увидел две строки.

| id | reason |
|---:|---|
| 2 | опоздал потому что пересобирал докер |
| 1 | Кот уснул на рюкзаке. |

Затем я проверил, где PostgreSQL хранит данные.

```bash
docker volume ls --filter name=board-data
docker inspect "$(docker compose ps -q db)" \
  --format '{{range .Mounts}}{{.Name}} -> {{.Destination}}{{end}}'
```

К контейнеру `db` подключён именованный том `oops-labs_board-data`. Точка монтирования внутри контейнера — `/var/lib/postgresql/data`.

![Создание записи, две строки в PostgreSQL и подключённый том](terminal/volume-before.png)

### После пересоздания контейнера

Я записал ID контейнера PostgreSQL, удалил контейнер и запустил сервис `db` заново. После перехода в состояние `healthy` я повторил запрос к таблице и проверил подключённый том.

```bash
docker compose ps -q db
docker compose rm -sf db
docker compose up -d --wait db
docker compose ps -q db
docker compose exec db psql -U board -d board \
  -c "SELECT * FROM excuses ORDER BY id DESC LIMIT 5;"
docker inspect "$(docker compose ps -q db)" \
  --format '{{range .Mounts}}{{.Name}} -> {{.Destination}}{{end}}'
```

| Что проверил | До удаления | После запуска |
|---|---|---|
| Первые 12 символов ID контейнера | `f21e9626f65e` | `1d5f7e4351d1` |
| Том PostgreSQL | `oops-labs_board-data` | `oops-labs_board-data` |
| ID записей в порядке вывода | 2, 1 | 2, 1 |

![Новый ID контейнера, обе записи и прежний том PostgreSQL](terminal/volume-after.png)

ID изменился, значит, Compose создал новый контейнер. Он подключил прежний том к `/var/lib/postgresql/data`. Тексты обеих записей совпали с исходными, включая добавленную через API запись с `id=2`. Удаление контейнера сохранило данные в именованном томе.

## Проверка сетевой изоляции

### Подключение контейнеров к сетям

Я вывел список сетей проекта и проверил, какие контейнеры подключены к каждой из них.

```bash
docker network ls --filter name=oops-labs
docker network inspect oops-labs_front \
  --format '{{range .Containers}}{{println .Name}}{{end}}'
docker network inspect oops-labs_data \
  --format '{{range .Containers}}{{println .Name}}{{end}}'
```

Docker показал две локальные сети с драйвером `bridge`. Состав участников совпал с конфигурацией Compose.

| Сеть | Подключённые сервисы |
|---|---|
| `oops-labs_front` | `spare`, `api`, `web` |
| `oops-labs_data` | `spare`, `db`, `api` |

![Список сетей и контейнеров в каждой сети](terminal/networks.png)

Оба экземпляра API входят в обе сети. У Nginx и PostgreSQL общей сети нет.

### Проверка TCP-соединения с PostgreSQL

Я получил IP-адрес контейнера базы и использовал его в обеих проверках, чтобы исключить влияние DNS.

```bash
DB_IP=$(docker inspect "$(docker compose ps -q db)" \
  --format '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}')
echo "$DB_IP"
docker compose exec -T web sh -c "nc -w 2 $DB_IP 5432 </dev/null"
echo "Exit code: $?"
docker compose exec -T api node -e "
const s = require('net').connect(5432, '$DB_IP', () => {
  console.log('api -> db:5432 OK');
  s.end();
});
s.setTimeout(3000, () => process.exit(1));
"
```

![Проверка порта PostgreSQL из web и api](terminal/tcp.png)

Из `web` команда `nc` завершилась с кодом `1`. Из `api` соединение с тем же адресом `172.18.0.2:5432` установилось, и Node.js вывел `api -> db:5432 OK`. Результат согласуется со схемой сетей. Только у второго из проверенных контейнеров есть общая сеть с PostgreSQL.

## Вывод

После изменения `server.js` Docker повторно использовал слой зависимостей многостадийного образа. В этом запуске время пересборки сократилось с 5,29 до 1,53 с. Приложение работало от пользователя `node`, а все четыре сервиса прошли проверки готовности. При пересоздании контейнера PostgreSQL обе записи сохранились в именованном томе. Из API удалось подключиться к базе напрямую, из Nginx — нет.
