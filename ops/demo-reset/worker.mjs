/*
 * Resets the public demo every hour by calling its reset endpoint, the same call the GitHub
 * workflow makes by hand. It lives on Cloudflare because GitHub's scheduled runs were not
 * reliable enough for a banner that counts down to the full hour: they came every 4 to 8
 * hours, and GitHub switched the schedule off entirely after 60 days without a commit.
 *
 * Throwing marks the run as failed in the Cloudflare dashboard, which is the only place a
 * failed reset shows up.
 */
const worker = {
  async scheduled(_controller, env) {
    const response = await fetch(env.DEMO_RESET_URL, {
      method: 'POST',
      headers: { authorization: `Bearer ${env.CRON_SECRET}` },
    })
    if (!response.ok) {
      throw new Error(`Reset failed with HTTP ${response.status}: ${await response.text()}`)
    }
  },
}

export default worker
