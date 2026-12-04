import pino from 'pino';

export const logLevel = pino({ level: 'warn' }).level;
