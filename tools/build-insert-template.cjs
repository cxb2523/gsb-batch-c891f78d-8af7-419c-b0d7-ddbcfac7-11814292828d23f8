// Local dev helper: generates tmp/insert_template.js the same way make.sh does,
// but portable on Windows where the bash heredoc/template step is inconvenient.
const fs = require('fs');
const path = require('path');

const repo = path.resolve(__dirname, '..');
const globalCss = fs.readFileSync(path.join(repo, 'tmp/global.default.css'), 'utf8');
const scopedCss = fs.readFileSync(path.join(repo, 'tmp/scoped.default.css'), 'utf8');
const templateHtml = fs.readFileSync(path.join(repo, 'tmp/template.default.html'), 'utf8');

const out = `// auto-generated source, done via make.sh
			import {__} from '../src/primitives/i18n.js';
			/** @summary insert styles into host document */
			export function insert_style() {
				const style = document.createElement('style');
				style.innerHTML = \`${globalCss}\`;
				document.head.appendChild(style);
			}
			/** @summary template to be inserted into webcomponent */
			export function template() {
				return \`<style>${scopedCss}</style>${templateHtml}\`;
			}
		`;

fs.writeFileSync(path.join(repo, 'tmp/insert_template.js'), out);
console.log('tmp/insert_template.js written');
