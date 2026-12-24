'use strict';
const http = require('http');
const { createHandler } = require('./app');
const port = Number(process.env.PORT) || 3000;
http.createServer(createHandler()).listen(port, () => {
  console.log(`jj-music-api listening on http://localhost:${port}`);
});
