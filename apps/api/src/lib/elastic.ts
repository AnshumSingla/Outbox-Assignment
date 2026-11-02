import { Client } from '@elastic/elasticsearch';
import { env } from '../config/env';

export const es = new Client({ node: env.ELASTICSEARCH_URL, requestTimeout: 5000, maxRetries: 1 });

export const EMAILS_INDEX = env.ELASTICSEARCH_INDEX;
