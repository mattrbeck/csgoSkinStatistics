/* The name tag: the small black plate a renamed gun or knife wears, with its name on it.
   The game has one plate for all of them, hung on the weapon's `nametag` attachment, and writes
   the name into a copy of the plate's picture (tools/nametag.py: where each weapon's plate sits,
   and the game's own rule for the text). Mixed into SkinRenderer as the charms are.

     await R.setNameTag({ mesh, layout, mounts, left, text, tex })   once: the plate itself
     R.setName('Fluffy')                                            after setItem; null takes it off

   A page has both in one (SiteRenderer): `list` is the item's own (i/<item>.json), whose `l` names the plate's file.

     await R.nameTag(list, 'Fluffy')                                after open, as its stickers are

   Read from the game: the plate, its picture and material, its place on every body, the text's
   corner (0.04, 0.038 of the picture), its grey (241) and its font (Arial Narrow).
   A guess: the size of the letters. The recipe names none. At 40 of the picture's 512 the
   capitals sit in the middle of the black field, and the twenty capitals a name can have just
   fill it, so that is what is used; a wider name is drawn smaller. */
const SIZE = 40, ASCENT = 0.905, NARROW = 0.82;   /* the letters; Arial's height above the line; how wide Arial Narrow is beside Arial */

/* A name as it is written on the plate: one line, no control characters, and no longer than the plate could hold. */
export const plateName = s => [...String(s ?? '').normalize('NFC').replace(/[\p{Cc}\p{Zl}\p{Zp}\s]+/gu, ' ').trim()].slice(0, 40).join('');

export const NAMETAG = {
  async setNameTag(src) {
    if (this._nt) return this._nt;
    const { nv, ni } = src.layout, m = src.mesh, [plate, rm] = await Promise.all([this._bitmap(src.tex.color), this._bitmap(src.tex.rm)]);
    /* the plate is every item's: its pictures stay out of the store that is emptied between items */
    return this._nt = { nv, ni, plate, rm: this._ntUp(rm, this.gl.RGBA8), mounts: src.mounts, left: src.left || {}, text: src.text,
      pos: new Float32Array(m, 0, nv * 3), nrm: new Float32Array(m, nv * 12, nv * 3), uv: new Float32Array(m, nv * 24, nv * 2), idx: new Uint16Array(m, nv * 32, ni) };
  },
  async nameTag(list, name) {
    const it = this.item; if (!list.l || !plateName(name)) return 0;
    if (!this._nt) { const b = await this._bundle(list.l); await this.setNameTag(Object.assign({}, b, { mesh: await this.files.get(list.l + '#mesh').arrayBuffer() })); }
    return this.item === it && this.setName(name) ? 1 : 0;
  },
  /* The current item's name. False if there is no plate for it, or nothing to write. */
  setName(name) {
    const it = this.item, S = this._nt, s = plateName(name); if (!it) return false;
    if (!S || !s || it.glove) { this._ntDrop(it); return false; }
    if (it.nt && it.nt.name === s) return true;
    /* an earlier pose of a body is a mesh of its own, with the plate where that pose has it */
    const old = it.era && it.era.pose && it.w.bodies[it.body].old, M = S.mounts[it.weaponKey] || {}, at = M[it.body + (old ? '.old' : '')]; this._ntDrop(it); if (!at) return false;
    const gl = this.gl, n = S.nv * 3, pos = new Float32Array(n), nrm = new Float32Array(n);
    for (let i = 0; i < n; i += 3) for (let r = 0; r < 3; r++) {
      const a = at[r * 4], b = at[r * 4 + 1], c = at[r * 4 + 2];
      pos[i + r] = a * S.pos[i] + b * S.pos[i + 1] + c * S.pos[i + 2] + at[r * 4 + 3]; nrm[i + r] = a * S.nrm[i] + b * S.nrm[i + 1] + c * S.nrm[i + 2];
    }
    const vao = gl.createVertexArray(); gl.bindVertexArray(vao);
    const bufs = [[0, pos, 3], [1, S.uv, 2], [2, nrm, 3]].map(([loc, data, k]) => { const b = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, b); gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW); gl.enableVertexAttribArray(loc); gl.vertexAttribPointer(loc, k, gl.FLOAT, false, 0, 0); return b; });
    const ib = gl.createBuffer(); gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ib); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, S.idx, gl.STATIC_DRAW); bufs.push(ib);
    gl.bindVertexArray(null);
    it.nt = { name: s, vao, bufs, tex: this._ntWrite(s), half: (S.left[it.weaponKey] || []).includes(it.body) ? 1 : 0 };
    return true;
  },
  _ntDrop(it) { const t = it && it.nt, gl = this.gl; if (!t) return; gl.deleteVertexArray(t.vao); t.bufs.forEach(b => gl.deleteBuffer(b)); gl.deleteTexture(t.tex); it.nt = null; },
  /* The plate's picture with the name over it. Arial Narrow where the machine has it, else Arial
     (or whatever stands in for it) drawn as narrow; the browser finds letters neither has. */
  _ntWrite(s) {
    const gl = this.gl, { plate, text } = this._nt, w = plate.width, h = plate.height, k = w / 512, c = typeof OffscreenCanvas === 'function' ? new OffscreenCanvas(w, h) : Object.assign(document.createElement('canvas'), { width: w, height: h }), x = c.getContext('2d');
    x.drawImage(plate, 0, 0);
    const wide = f => { x.font = '40px ' + f; return x.measureText('Name tag 0').width; }, has = wide('"' + text.font + '",monospace') !== wide('monospace');
    const font = has ? '"' + text.font + '",Arial,sans-serif' : 'Arial,Helvetica,sans-serif', thin = has ? 1 : NARROW, left = text.at[0] * w, room = w - 2 * left;
    x.direction = 'ltr'; x.textBaseline = 'alphabetic'; x.fillStyle = 'rgb(' + text.color + ')';
    x.font = SIZE * k + 'px ' + font; const fit = Math.min(1, room / (x.measureText(s).width * thin || 1));
    /* a name that had to be made smaller keeps to the middle of the line a full-sized one stands on */
    x.translate(left, text.at[1] * w + SIZE * k * (ASCENT - 0.358 * (1 - fit))); x.scale(thin * fit, fit); x.fillText(s, 0, 0);
    return this._ntUp(c, gl.SRGB8_ALPHA8);
  },
  _ntUp(pic, kind) {
    const gl = this.gl, t = gl.createTexture(), an = gl.getExtension('EXT_texture_filter_anisotropic'); gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, t);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false); gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.texImage2D(gl.TEXTURE_2D, 0, kind, gl.RGBA, gl.UNSIGNED_BYTE, pic); gl.generateMipmap(gl.TEXTURE_2D);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    if (an) gl.texParameterf(gl.TEXTURE_2D, an.TEXTURE_MAX_ANISOTROPY_EXT, 8);
    return t;
  },
  /* Drawn after the weapon by the build that just lit it, as a finished material: its picture, and its roughness and metalness. */
  _ntDraw(it, L) {
    const gl = this.gl, U = n => this.U(n), t = it.nt; gl.bindVertexArray(t.vao);
    gl.uniform1i(U('uBake'), 2); gl.uniform1f(U('uHasOcc'), 1); gl.uniform4f(U('uGlit'), 0, 0, 0, 0); gl.uniform3f(U('uIrid'), 0, 0, 0); gl.uniform1f(U('uPearl'), 0); gl.uniform1f(U('uMetalBias'), L.metalBias); gl.uniform1f(U('uNrmMap'), 0);
    [[3, t.tex], [4, this._nt.rm], [8, this._white], [7, this._flat]].forEach(([u, x]) => { gl.activeTexture(gl.TEXTURE0 + u); gl.bindTexture(gl.TEXTURE_2D, x); });
    gl.drawElements(gl.TRIANGLES, this._nt.ni, gl.UNSIGNED_SHORT, 0); gl.bindVertexArray(null);
  },
};
