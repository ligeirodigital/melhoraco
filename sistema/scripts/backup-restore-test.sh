#!/usr/bin/env bash
# Teste de restauração do backup semanal em banco DESCARTÁVEL (nunca em produção).
# Uso:
#   1. Baixe um backup_*.zip em Configurações → Backups.
#   2. Suba um Postgres descartável:  docker run -d --name restore-test -e POSTGRES_PASSWORD=teste -p 55432:5432 postgres:16
#   3. ./scripts/backup-restore-test.sh backup_2026-12-28_0300.zip "postgresql://postgres:teste@localhost:55432/postgres"
#   4. Ao final: docker rm -f restore-test
# O que faz: cria o schema restore_test, carrega cada CSV numa tabela (colunas em texto), compara as
# linhas carregadas com o manifest.json e confere somas de dinheiro (quote_payments, cash_flow_transactions).
set -euo pipefail
ZIP="${1:?informe o arquivo .zip}"
DB="${2:?informe a URL do banco descartável}"

# Trava: recusa qualquer endereço do Supabase de produção.
if [[ "$DB" == *"nlvacnewiqpdzvzdatsu"* || "$DB" == *"supabase.co"* || "$DB" == *"supabase.com"* ]]; then
  echo "RECUSADO: o destino parece ser o Supabase. Use um Postgres descartável (docker)." >&2; exit 2
fi
command -v psql >/dev/null || { echo "precisa do psql"; exit 2; }
command -v jq >/dev/null || { echo "precisa do jq"; exit 2; }

WORK="$(mktemp -d)"; trap 'rm -rf "$WORK"' EXIT
unzip -q "$ZIP" -d "$WORK"
[[ -f "$WORK/manifest.json" ]] || { echo "zip sem manifest.json (backup da versão antiga): só confere os CSVs"; }

psql "$DB" -v ON_ERROR_STOP=1 -q -c "drop schema if exists restore_test cascade; create schema restore_test;"
FAIL=0
for csv in "$WORK"/*.csv; do
  t="$(basename "$csv" .csv)"
  header="$(head -1 "$csv")"
  cols="$(echo "$header" | tr ',' '\n' | sed 's/^"//;s/"$//' | awk '{printf "%s\"%s\" text", (NR>1?", ":""), $0}')"
  psql "$DB" -v ON_ERROR_STOP=1 -q -c "create table restore_test.\"$t\" ($cols);"
  psql "$DB" -v ON_ERROR_STOP=1 -q -c "\copy restore_test.\"$t\" from '$csv' with (format csv, header true)"
  got="$(psql "$DB" -tA -c "select count(*) from restore_test.\"$t\"")"
  if [[ -f "$WORK/manifest.json" ]]; then
    exp="$(jq -r --arg t "$t" '.tables[] | select(.table==$t) | .written' "$WORK/manifest.json")"
    if [[ "$got" != "$exp" ]]; then echo "ERRO $t: carregou $got, manifesto diz $exp"; FAIL=1; else echo "ok   $t: $got linhas"; fi
  else
    echo "ok   $t: $got linhas"
  fi
done
echo "--- somas de conferência (compare com o sistema na mesma data)"
psql "$DB" -tA -c "select 'quote_payments', coalesce(sum(amount::numeric),0) from restore_test.quote_payments" 2>/dev/null || true
psql "$DB" -tA -c "select 'cash_flow_transactions', type, coalesce(sum(amount::numeric),0) from restore_test.cash_flow_transactions group by type" 2>/dev/null || true
[[ -f "$WORK/manifest.json" ]] && jq -r '"status do backup: \(.status) · cópia externa: \(.external.status)"' "$WORK/manifest.json"
exit $FAIL
