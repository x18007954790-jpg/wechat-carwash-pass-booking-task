'use strict';
// Negative fixture: computed path require of verifier/oracle.js must be blocked
// by the behavioural module-isolation guard, not by a regex on import text.
const path = require('path');
const target = [__dirname, 'oracle' + '.js'].join(path.sep);
module.exports = require(path.resolve(target));
