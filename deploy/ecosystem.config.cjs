module.exports = {
  apps: [
    {
      name: 'ohb-pcms-api',
      cwd: '/opt/ohb-pcms/backend',
      script: '/opt/ohb-pcms/venv/bin/gunicorn',
      args: 'app.main:app --workers 4 --worker-class uvicorn.workers.UvicornWorker --bind 127.0.0.1:8000 --timeout 120',
      interpreter: 'none',
      autorestart: true,
      max_restarts: 10,
      env: {
        PYTHONUNBUFFERED: '1',
      },
      out_file: '/opt/ohb-pcms/logs/api-out.log',
      error_file: '/opt/ohb-pcms/logs/api-error.log',
      merge_logs: true,
      time: true,
    },
  ],
};
