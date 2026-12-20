import { MONITORED_JOBS, scheduledJobProblem } from '../utils/jobMonitoring.js';

const RETRY_DELAYS_MS = [2000, 5000];
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export function registerJobMonitoringHealth(app, { request: requestOnce, project, region = 'europe-west2', attention, now = Date.now,
  logger = console, wait = sleep }) {
  let cached = null;
  let checkedAt = 0;
  let pending = null;
  // A momentary Google API error would otherwise be cached as an outage and fail every uptime region for five minutes.
  const request = async (url) => {
    for (let attempt = 0; ; attempt++) {
      try {
        return await requestOnce(url);
      } catch (error) {
        if (attempt >= RETRY_DELAYS_MS.length) throw error;
        logger.warn?.('Scheduled-job health request failed; retrying:', error.code || error.response?.status || 'monitoring-unavailable');
        await wait(RETRY_DELAYS_MS[attempt]);
      }
    }
  };
  // Needs attention is a record of the result; a Firestore error must not report healthy jobs as failing.
  const record = async (action, ...args) => {
    try {
      await attention[action](...args);
    } catch (error) {
      logger.error('Scheduled-job attention update failed:', error.code || 'attention-unavailable');
    }
  };
  const check = async () => {
    const results = await Promise.all(Object.entries(MONITORED_JOBS).map(async ([name, config]) => {
      const scheduler = await request(`https://cloudscheduler.googleapis.com/v1/projects/${project}/locations/${region}/jobs/${name}`);
      let execution = null;
      if (config.run && scheduler.state === 'ENABLED') {
        const result = await request(`https://run.googleapis.com/v2/projects/${project}/locations/${region}/jobs/${name}/executions?pageSize=1`);
        execution = result.executions?.[0];
      }
      const problem = scheduledJobProblem(name, scheduler, execution, new Date(now()));
      if (problem) {
        await record('raise', 'scheduled-job', name, { detail: `${name}: ${problem}`, alert: false });
      } else {
        await record('settle', 'scheduled-job', name);
      }
      return problem ? name : null;
    }));
    const problems = results.filter(Boolean);
    return { status: problems.length ? 'unavailable' : 'ok', jobsNeedingAttention: problems.length };
  };
  app.get('/health/jobs', async (req, res) => {
    res.set('Cache-Control', 'no-store');
    if (!project) return res.status(503).json({ status: 'unavailable' });
    try {
      if (!cached || now() - checkedAt >= 5 * 60 * 1000) {
        pending ||= check().then((result) => { cached = result; checkedAt = now(); return result; }).finally(() => { pending = null; });
        await pending;
      }
      res.status(cached.status === 'ok' ? 200 : 503).json(cached);
    } catch (error) {
      logger.error('Scheduled-job health check failed:', error.code || 'monitoring-unavailable');
      cached = { status: 'unavailable' };
      checkedAt = now();
      res.status(503).json(cached);
    }
  });
}
