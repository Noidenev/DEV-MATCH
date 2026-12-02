const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');

const uiFiles=[
  'assets/js/client-profile.js',
  'assets/js/developer-profile.js',
  'assets/js/find-clients.js',
  'assets/js/find-developers.js',
  'assets/js/my-profile.js',
  'devmatch-client-dashboard.html',
  'devmatch-client-profile.html',
  'devmatch-developer-profile.html',
  'devmatch-my-profile.html'
];

test('empty rating and review states use a hyphen throughout the UI',()=>{
  for(const file of uiFiles){
    const source=fs.readFileSync(path.join(__dirname,'..',file),'utf8');
    assert.doesNotMatch(source,/Belum ada rating|No ratings yet|No reviews yet|no reviews yet/i,file);
  }
});
