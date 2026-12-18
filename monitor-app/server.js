'use strict';
const http = require('http');
const path = require('path');
const { createApp } = require('./app');

const need = (k) => { if (!process.env[k]) { console.error(`Missing env var ${k}. See .env.example`); process.exit(1); } return process.env[k]; };

const app = createApp({
  clientId: need('CLIENT_ID'),
  clientSecret: need('CLIENT_SECRET'),
  redirectUri: process.env.REDIRECT_URI || 'https://yousufquranacademy.com/monitor/oauth/callback',
  dashboardPassword: need('DASHBOARD_PASSWORD'),
  dataDir: process.env.DATA_DIR || path.join(__dirname, 'data'),
});

const port = Number(process.env.PORT) || 3000;
http.createServer(app.handler).listen(port, '127.0.0.1', () => {
  console.log(`Event Monitor listening on 127.0.0.1:${port} (put HTTPS reverse proxy in front, path /monitor)`);
});
