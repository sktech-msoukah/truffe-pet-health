#!/usr/bin/env node
// CDK entry point (plan D2): one env per synth, `-c env=dev|prod` (plan D3). [PLT-01] [PFR-002]
import { App } from 'aws-cdk-lib';
import { buildApp } from '../lib/app-builder.ts';

buildApp(new App());
