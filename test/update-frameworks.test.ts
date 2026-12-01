import assert from 'node:assert/strict'
import { test } from 'node:test'
import { sealedCdhash } from '../src/main/update/frameworks.ts'

const codeResources = `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0">
<dict>
	<key>files</key>
	<dict>
		<key>Resources/app.asar</key>
		<data>
		AAAA
		</data>
	</dict>
	<key>files2</key>
	<dict>
		<key>Frameworks/Electron Framework.framework</key>
		<dict>
			<key>cdhash</key>
			<data>
			3q2+7wABAgMEBQYHCAkKCwwNDg8=
			</data>
			<key>requirement</key>
			<string>identifier "com.github.Electron.framework" and certificate root = H"00"</string>
		</dict>
		<key>Frameworks/Plenum Helper.app</key>
		<dict>
			<key>cdhash</key>
			<data>
			AQIDBAUGBwgJCgsMDQ4PEBESExQ=
			</data>
		</dict>
	</dict>
</dict>
</plist>`

test('sealedCdhash liest den cdhash eines Frameworks als Hex', () => {
  assert.equal(sealedCdhash(codeResources, 'Frameworks/Electron Framework.framework'), 'deadbeef000102030405060708090a0b0c0d0e0f')
  assert.equal(sealedCdhash(codeResources, 'Frameworks/Plenum Helper.app'), '0102030405060708090a0b0c0d0e0f1011121314')
})

test('sealedCdhash liefert null ohne Eintrag', () => {
  assert.equal(sealedCdhash(codeResources, 'Frameworks/Squirrel.framework'), null)
  assert.equal(sealedCdhash(codeResources, 'Resources/app.asar'), null)
})
