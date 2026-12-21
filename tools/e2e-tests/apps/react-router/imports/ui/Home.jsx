import React from 'react';
import { Hello } from './Hello.jsx';
import { Info } from './Info.jsx';
import '../api/server/marker';

console.log('METEOR_CLIENT_LAZY_MARKER');

export const Home = () => (
  <div>
    <h1>Welcome to Meteor!</h1>
    <Hello/>
    <Info/>
  </div>
);
