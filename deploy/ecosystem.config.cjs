module.exports = {
  apps: [
    {
      name: 'ohb-pcms',
      cwd: '/opt/ohb-pcms',
      script: 'server.js',
      instances: 1,
      exec_mode: 'fork',
      autorestart: true,
      max_restarts: 10,
      env: {
        NODE_ENV: 'production',
        APP_ENV: 'production',
        PORT: '3000',
      },
      out_file: '/opt/ohb-pcms/logs/app-out.log',
      error_file: '/opt/ohb-pcms/logs/app-error.log',
      merge_logs: true,
      time: true,
    },
  ],
};
