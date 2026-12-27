module.exports = {
  apps: [{
    name: 'carracosta',
    script: 'index.js',
    cwd: __dirname,
    restart_delay: 3000,
    min_uptime: 10000,
    max_restarts: 10
  }]
};
