#!/usr/bin/env bash
# One-time (idempotent) setup: lets GitHub Actions deploy to the Azure web app WITHOUT any stored password.
#
#   az login              # as an owner of the subscription
#   bash scripts/azure-deploy-identity.sh
#
# What it creates:
#   - an Entra ID app registration + service principal ("snow-itsm-github-deploy")
#   - a federated credential that trusts ONLY GitHub runs of this repo's "production" environment
#   - the "Website Contributor" role on this ONE web app (nothing else in the subscription)
# It prints the three non-secret IDs the workflow needs. Revoke access any time by deleting the app registration.
set -euo pipefail
export MSYS_NO_PATHCONV=1 # Git Bash on Windows would otherwise rewrite /subscriptions/... into a Windows path

REPO="${REPO:-manishsant1/SNOW}"
APP="${APP:-snow-itsm}"
RG="${RG:-snow-itsm-rg}"
NAME="snow-itsm-github-deploy"
ENVIRONMENT="${ENVIRONMENT:-production}"

SCOPE=$(az webapp show -n "$APP" -g "$RG" --query id -o tsv)
SUB=$(az account show --query id -o tsv)
TENANT=$(az account show --query tenantId -o tsv)

APP_ID=$(az ad app list --display-name "$NAME" --query "[0].appId" -o tsv)
if [ -z "$APP_ID" ]; then
  APP_ID=$(az ad app create --display-name "$NAME" --query appId -o tsv)
  echo "created app registration $NAME"
else
  echo "app registration $NAME already exists"
fi
az ad sp show --id "$APP_ID" >/dev/null 2>&1 || az ad sp create --id "$APP_ID" >/dev/null

CRED="github-$ENVIRONMENT"
if [ -z "$(az ad app federated-credential list --id "$APP_ID" --query "[?name=='$CRED'].name" -o tsv)" ]; then
  FILE=$(mktemp)
  cat > "$FILE" <<JSON
{ "name": "$CRED", "issuer": "https://token.actions.githubusercontent.com",
  "subject": "repo:$REPO:environment:$ENVIRONMENT", "audiences": ["api://AzureADTokenExchange"] }
JSON
  az ad app federated-credential create --id "$APP_ID" --parameters "@$FILE" >/dev/null
  rm -f "$FILE"
  echo "trust added: only GitHub runs of $REPO in the '$ENVIRONMENT' environment"
else
  echo "federated credential $CRED already exists"
fi

granted() { [ -n "$(az role assignment list --assignee "$APP_ID" --scope "$SCOPE" --query "[?roleDefinitionName=='Website Contributor'].id" -o tsv 2>/dev/null)" ]; }
if granted; then
  echo "role already granted"
else
  # a freshly created service principal can take a moment to become assignable
  for i in 1 2 3 4 5 6; do
    az role assignment create --assignee "$APP_ID" --role "Website Contributor" --scope "$SCOPE" >/dev/null 2>/tmp/role-error.txt && break || sleep 10
  done
  if granted; then echo "role granted: Website Contributor on $APP only"; else echo "ERROR: could not grant the role:"; cat /tmp/role-error.txt; exit 1; fi
fi

echo
echo "AZURE_CLIENT_ID=$APP_ID"
echo "AZURE_TENANT_ID=$TENANT"
echo "AZURE_SUBSCRIPTION_ID=$SUB"
