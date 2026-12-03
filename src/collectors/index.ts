import { Collector, PLATFORMS } from '../types';
import { bufferCollector } from './buffer';

/** Every platform is read from Buffer; one with no Buffer channel is skipped. */
export const COLLECTORS: Collector[] = PLATFORMS.map(bufferCollector);
