'use strict';

const path = require('path');
const dotenv = require('dotenv');

const ENV_FILE = process.env.CONF_ENV_FILE || path.join(__dirname, '..', 'conf.env');

dotenv.config({ path: ENV_FILE });

module.exports = { ENV_FILE };
