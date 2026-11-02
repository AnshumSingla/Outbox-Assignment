import type { Job } from 'bullmq';
import { indexEmailById } from '../modules/search/search.service';
import type { IndexJobData } from '../queues';

export async function processIndexEmail(job: Job<IndexJobData>): Promise<void> {
  await indexEmailById(job.data.emailId);
}
