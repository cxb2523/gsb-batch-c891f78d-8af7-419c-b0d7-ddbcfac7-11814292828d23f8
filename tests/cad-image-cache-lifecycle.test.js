import test from 'node:test';
import assert from 'node:assert/strict';
import { Renderer, ImageStore, collectImageSources } from '../src/cad/renderer.js';
import { Viewport } from '../src/cad/viewport.js';
import { createDocument, addEntities, removeEntities } from '../src/cad/document.js';

// Image controlável: cada src vira uma instância; load() simula o fim da carga
// assíncrona (onload dispara depois do primeiro quadro, como num dataURL grande).
class FakeImage {
    static instances = [];
    static reset() { FakeImage.instances.length = 0; }
    constructor() {
        this.src = '';
        this.onload = null;
        this.onerror = null;
        this.naturalWidth = 0;
        this.naturalHeight = 0;
        this.complete = false;
        this.released = false;
        FakeImage.instances.push(this);
    }
    set src(value) {
        if (value === '') { this.released = true; this._src = ''; return; }
        this._src = value;
    }
    get src() { return this._src; }
    load(naturalWidth = 100, naturalHeight = 50) {
        this.naturalWidth = naturalWidth;
        this.naturalHeight = naturalHeight;
        this.complete = true;
        this.onload?.();
    }
    fail() {
        this.complete = true;
        this.onerror?.();
    }
}

function createImageFactory() {
    FakeImage.reset();
    return () => new FakeImage();
}

function recordingCanvas(drawLog) {
    const noop = () => {};
    const ctx = new Proxy({}, {
        get(target, prop) {
            if (prop in target) return target[prop];
            if (prop === 'drawImage') return (...args) => drawLog.push(args);
            if (prop === 'strokeRect') return (...args) => drawLog.push(['strokeRect', ...args]);
            return noop;
        },
        set(target, prop, value) { target[prop] = value; return true; },
    });
    return { width: 800, height: 600, style: {}, getContext: () => ctx };
}

function makeRenderer(drawLog = []) {
    const viewport = new Viewport(800, 600);
    viewport.scale = 2;
    viewport.originX = 0;
    viewport.originY = 400;
    const renderer = new Renderer(recordingCanvas(drawLog), viewport, { createImage: createImageFactory() });
    return { renderer, viewport };
}

const imageEntity = (id, src, extra = {}) => ({
    id, type: 'image', position: { x: 0, y: 0 }, width: 100, height: 50,
    rotation: 0, src, opacity: 1, layer: '0', ...extra,
});

const drawState = (doc, extra = {}) => ({
    doc, selection: new Set(), hover: null, ...extra,
});

test('ImageStore.acquire carrega um endereço uma única vez mesmo com várias entidades', () => {
    const store = new ImageStore(createImageFactory());
    let redraws = 0;
    const onReady = () => { redraws++; };
    const a = store.acquire('data:a', onReady);
    const b = store.acquire('data:a', onReady);
    const c = store.acquire('data:a', onReady);
    assert.equal(a, b);
    assert.equal(b, c);
    assert.equal(FakeImage.instances.length, 1);
    assert.equal(store.size, 1);

    FakeImage.instances[0].load();
    assert.equal(redraws, 1, 'onload dispara exatamente um redraw');
    // Novo acquire depois de carregada não inventa um segundo redraw.
    store.acquire('data:a', onReady);
    assert.equal(redraws, 1);
});

test('caminho normal: inserir imagem, primeiro quadro vira caixa e o onload tardio dispara redraw com o bitmap', () => {
    const drawLog = [];
    const { renderer } = makeRenderer(drawLog);
    let redrawRequests = 0;
    renderer.onImageReady = () => { redrawRequests++; };

    let doc = addEntities(createDocument(), [imageEntity('img1', 'data:photo')]);
    renderer.draw(drawState(doc));

    // O placeholder da imagem é um strokeRect no tamanho dela em tela (200×100);
    // ignora outros strokeRect (marcadores de fitPoints de spline etc.).
    const firstFrameBoxes = drawLog.filter((call) => call[0] === 'strokeRect' && call[3] === 200 && call[4] === 100);
    const firstFrameBitmaps = drawLog.filter((call) => call[0] !== 'strokeRect');
    assert.equal(firstFrameBoxes.length, 1, 'imagem ainda carregando desenha o retângulo placeholder');
    assert.equal(firstFrameBitmaps.length, 0, 'sem drawImage antes do onload (nada de quadro branco)');
    assert.equal(renderer.imageStore.size, 1);
    assert.equal(redrawRequests, 0);

    // Carga assíncrona concluída depois do primeiro draw.
    FakeImage.instances[0].load(200, 100);
    assert.equal(redrawRequests, 1, 'onload tardio pede exatamente um redraw');

    drawLog.length = 0;
    renderer.draw(drawState(doc)); // mesmo doc: sync é identidade, nada é recarregado
    const bitmaps = drawLog.filter((call) => call[0] !== 'strokeRect');
    assert.equal(bitmaps.length, 1, 'no redraw pós-onload a imagem é pintada de fato');
    assert.equal(FakeImage.instances.length, 1, 'pan/zoom/redraw não recarregam a imagem');
});

test('caminho normal: troca de tema repinta a imagem já carregada sem esvaziar o cache nem mostrar caixa', () => {
    const drawLog = [];
    const { renderer } = makeRenderer(drawLog);
    let doc = addEntities(createDocument(), [imageEntity('img1', 'data:photo')]);
    renderer.draw(drawState(doc));
    FakeImage.instances[0].load(200, 100);
    assert.equal(renderer.theme.name, 'dark');

    renderer.setTheme('light');
    assert.equal(renderer.theme.name, 'light');
    drawLog.length = 0;
    renderer.draw(drawState(doc));
    let bitmaps = drawLog.filter((call) => call[0] !== 'strokeRect');
    assert.equal(bitmaps.length, 1, 'tema claro: a imagem carregada continua sendo desenhada (não volta a ser caixa)');
    assert.equal(renderer.imageStore.size, 1, 'troca de tema não libera nem recarrega o raster');

    renderer.setTheme('dark');
    drawLog.length = 0;
    renderer.draw(drawState(doc));
    bitmaps = drawLog.filter((call) => call[0] !== 'strokeRect');
    assert.equal(bitmaps.length, 1, 'voltar ao tema escuro mantém a imagem na tela');
    assert.equal(FakeImage.instances.length, 1);
});

test('caminho negativo: apagar todas as entidades que usam um endereço libera a entrada do cache', () => {
    const drawLog = [];
    const { renderer } = makeRenderer(drawLog);
    let doc = addEntities(createDocument(), [imageEntity('img1', 'data:photo')]);
    renderer.draw(drawState(doc));
    assert.equal(renderer.imageStore.size, 1);
    const img = FakeImage.instances[0];

    doc = removeEntities(doc, ['img1']);
    renderer.draw(drawState(doc));
    assert.equal(renderer.imageStore.size, 0, 'sem referências, a entrada sai do cache');
    assert.equal(img.released, true, 'o bitmap é desanexado (img.src = "") para devolver a memória');
    assert.equal(img.onload, null, 'handlers desconectados: carga tardia não pede redraw órfão');

    // Se o mesmo endereço voltar (desfazer), uma carga nova é criada — não ressuscita entrada morta.
    const lateLoad = () => img.load();
    assert.doesNotThrow(lateLoad);
    doc = addEntities(createDocument(), [imageEntity('img2', 'data:photo')]);
    renderer.draw(drawState(doc));
    assert.equal(renderer.imageStore.size, 1);
    assert.equal(FakeImage.instances.length, 2, 'entrada liberada antes do onload gera um Image novo ao reutilizar o src');
});

test('caminho limite: dois entities compartilhando o endereço carregam uma vez; apagar um mantém o cache', () => {
    const drawLog = [];
    const { renderer } = makeRenderer(drawLog);
    let doc = addEntities(createDocument(), [
        imageEntity('img1', 'data:shared'),
        imageEntity('img2', 'data:shared', { position: { x: 200, y: 0 } }),
    ]);
    renderer.draw(drawState(doc));
    assert.equal(FakeImage.instances.length, 1, 'endereço compartilhado gera um único Image');
    assert.equal(renderer.imageStore.size, 1);
    FakeImage.instances[0].load(300, 150);

    doc = removeEntities(doc, ['img1']);
    drawLog.length = 0;
    renderer.draw(drawState(doc));
    assert.equal(renderer.imageStore.size, 1, 'ainda existe uma entidade referenciando o endereço: cache preservado');
    assert.equal(FakeImage.instances.length, 1, 'nenhum reload ao remover apenas uma das referências');
    const bitmaps = drawLog.filter((call) => call[0] !== 'strokeRect');
    assert.equal(bitmaps.length, 1, 'a entidade restante continua pintando o bitmap compartilhado');

    doc = removeEntities(doc, ['img2']);
    renderer.draw(drawState(doc));
    assert.equal(renderer.imageStore.size, 0, 'removida a última referência, a entrada é liberada');
});

test('caminho assíncrono: onload posterior ao primeiro draw dispara um único redraw mesmo após vários quadros', () => {
    const drawLog = [];
    const { renderer } = makeRenderer(drawLog);
    let redrawRequests = 0;
    renderer.onImageReady = () => { redrawRequests++; };
    let doc = addEntities(createDocument(), [imageEntity('img1', 'data:slow')]);

    // Vários pan/zoom (redraws com o mesmo doc) enquanto a imagem não carrega.
    renderer.draw(drawState(doc));
    renderer.draw(drawState(doc));
    renderer.draw(drawState(doc));
    assert.equal(FakeImage.instances.length, 1);
    assert.equal(redrawRequests, 0);
    assert.equal(drawLog.some((call) => call[0] === 'drawImage'), false, 'enquanto carrega, nenhum drawImage é emitido');

    FakeImage.instances[0].load(640, 480);
    assert.equal(redrawRequests, 1, 'o onload tardio dispara o redraw uma única vez');

    drawLog.length = 0;
    renderer.draw(drawState(doc));
    const bitmaps = drawLog.filter((call) => call[0] !== 'strokeRect');
    assert.equal(bitmaps.length, 1);
    // Sem clip, drawImage(img, 0, 0, w, h) usa o tamanho em tela (entidade × escala),
    // provando que o bitmap carregado tardiamente é o que vai para o canvas.
    assert.deepEqual(bitmaps[0].slice(1), [0, 0, 200, 100]);
});

test('imagem em definição de bloco também mantém o cache vivo e é liberada ao sumir do documento', () => {
    const store = new ImageStore(createImageFactory());
    const withBlock = {
        ...createDocument(),
        entities: [{ id: 'ins1', type: 'insert', name: 'B', layer: '0' }],
        blocks: { B: { basePoint: { x: 0, y: 0 }, entities: [imageEntity('blkImg', 'data:blocked')] } },
    };
    store.sync(withBlock);
    assert.equal(store.size, 0);
    store.acquire('data:blocked', () => {});
    assert.equal(store.size, 1);

    // Bloco ainda referencia: novo doc (commit) não pode liberar.
    store.sync({ ...withBlock, entities: [...withBlock.entities] });
    assert.equal(store.size, 1);

    // Remoção do bloco: endereço fica órfão e é liberado no próximo sync.
    const withoutBlock = { ...createDocument(), entities: [], blocks: {} };
    store.sync(withoutBlock);
    assert.equal(store.size, 0);
    assert.equal(FakeImage.instances[0].released, true);
});

test('collectImageSources deduplica endereços entre entities, blocos e inserts aninhados', () => {
    const doc = {
        entities: [
            imageEntity('a', 'data:1'),
            imageEntity('b', 'data:1'),
            { type: 'insert', definition: { entities: [imageEntity('c', 'data:2')] } },
            { type: 'line' },
        ],
        blocks: { B: { entities: [imageEntity('d', 'data:2'), { type: 'insert', definition: { entities: [imageEntity('e', 'data:3')] } }] } },
    };
    const sources = collectImageSources(doc);
    assert.deepEqual([...sources].sort(), ['data:1', 'data:2', 'data:3']);
    assert.deepEqual([...collectImageSources(null)], []);
});

test('bitmap corrompido remove a entrada para permitir nova tentativa no próximo quadro', () => {
    const store = new ImageStore(createImageFactory());
    store.acquire('data:broken', () => {});
    assert.equal(store.size, 1);
    FakeImage.instances[0].fail();
    assert.equal(store.size, 0, 'onerror não deixa a entrada falha presa no cache');
    assert.equal(store.has('data:broken'), false);

    // Nova tentativa cria um Image fresco em vez de reutilizar o que falhou.
    store.acquire('data:broken', () => {});
    assert.equal(store.size, 1);
    assert.equal(FakeImage.instances.length, 2);
});

test('recorte com mirror continua alinhado ao conteúdo após redraw (u0/u1 e mirrored preservados)', () => {
    const drawLog = [];
    const { renderer } = makeRenderer(drawLog);
    const clipped = imageEntity('img1', 'data:clip', {
        mirrored: true,
        clip: { u0: 0.25, u1: 0.75, v0: 0.1, v1: 0.9 },
    });
    const doc = addEntities(createDocument(), [clipped]);
    renderer.draw(drawState(doc));
    FakeImage.instances[0].load(1000, 800);

    drawLog.length = 0;
    renderer.setTheme('light');
    renderer.draw(drawState(doc));
    const drawImageCalls = drawLog.filter((call) => call[0] !== 'strokeRect');
    assert.equal(drawImageCalls.length, 1);
    // drawImage(img, sx, sy, sw, sh, dx, dy, dw, dh)
    const [, sx, sy, sw, sh, dx, dy, dw, dh] = drawImageCalls[0];
    // Espelhada: a faixa [u0,u1] vem das colunas [1-u1, 1-u0] do bitmap.
    assert.equal(sx, (1 - clipped.clip.u1) * 1000);
    assert.equal(sw, (clipped.clip.u1 - clipped.clip.u0) * 1000);
    assert.equal(sy, (1 - clipped.clip.v1) * 800);
    assert.equal(sh, (clipped.clip.v1 - clipped.clip.v0) * 800);
    assert.equal(dx, (1 - clipped.clip.u1) * 200);
    assert.equal(dw, (clipped.clip.u1 - clipped.clip.u0) * 200);
    assert.equal(dy, (1 - clipped.clip.v1) * 100);
    assert.equal(dh, (clipped.clip.v1 - clipped.clip.v0) * 100);
    // Geometria/DXF intactos: o render não muta a entidade.
    assert.equal(clipped.mirrored, true);
    assert.deepEqual(clipped.clip, { u0: 0.25, u1: 0.75, v0: 0.1, v1: 0.9 });
});
