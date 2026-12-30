name: TAWASA FCM Push Watcher

on:
  schedule:
    - cron: '*/5 * * * *'
  workflow_dispatch:

permissions:
  contents: read

jobs:
  send-pushes:
    runs-on: ubuntu-latest
    steps:
      - name: Checkout repository
        uses: actions/checkout@v4

      - name: Setup Node.js
        uses: actions/setup-node@v4
        with:
          node-version: '22'

      - name: Restore FCM sent state cache
        uses: actions/cache@v4
        with:
          path: backend/data/fcm-state.json
          key: fcm-state-${{ github.run_id }}
          restore-keys: |
            fcm-state-

      - name: Check & send pending FCM notifications
        env:
          FCM_SERVICE_ACCOUNT_JSON: ${{ secrets.FCM_SERVICE_ACCOUNT_JSON }}
        run: |
          if [ -z "$FCM_SERVICE_ACCOUNT_JSON" ]; then
            echo "::warning::Missing FCM_SERVICE_ACCOUNT_JSON repository secret."
            exit 0
          fi
          node backend/src/fcm-watcher.js --once
