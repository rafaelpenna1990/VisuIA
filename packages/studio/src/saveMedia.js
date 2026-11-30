// Salvar foto/vídeo gerado — um único helper usado por todos os estúdios.
//
// iPhone/iPad: o "download" comum cai no app Arquivos, não no Rolo da
// Câmera. Por isso, no iOS abrimos a folha de compartilhar do sistema com o
// arquivo — nela aparece "Salvar Imagem" / "Salvar Vídeo", que grava direto
// em Fotos. Se o navegador não deixar (ou a pessoa fechar a folha), caímos
// no download normal.
// Android e computador: download normal (o arquivo aparece na Galeria /
// Downloads).
// Se não for possível nem baixar (ex.: bloqueio de CORS), abre a mídia numa
// aba nova — aí é só segurar o dedo e escolher "Salvar".

function isIOS() {
    if (typeof navigator === 'undefined') return false;
    const ua = navigator.userAgent || '';
    if (/iPad|iPhone|iPod/.test(ua)) return true;
    // iPadOS novo se identifica como Mac, mas tem tela de toque.
    return navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1;
}

function mimeFor(blob, kind) {
    if (blob.type) return blob.type;
    return kind === 'video' ? 'video/mp4' : 'image/jpeg';
}

function triggerDownload(blob, filename) {
    const blobUrl = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = blobUrl;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(blobUrl), 4000);
}

// kind: 'video' | 'image'. Nunca lança erro.
export async function saveMedia(url, filename, kind = 'image') {
    if (!url) return;
    let blob;
    try {
        const response = await fetch(url);
        if (!response.ok) throw new Error('http ' + response.status);
        blob = await response.blob();
    } catch {
        window.open(url, '_blank');
        return;
    }

    if (isIOS() && typeof navigator.share === 'function' && typeof File !== 'undefined') {
        try {
            const file = new File([blob], filename, { type: mimeFor(blob, kind) });
            if (!navigator.canShare || navigator.canShare({ files: [file] })) {
                await navigator.share({ files: [file] });
                return;
            }
        } catch (err) {
            // A pessoa fechou a folha de compartilhar: não baixa de novo.
            if (err && err.name === 'AbortError') return;
            // Outro erro (ex.: o Safari exigiu um toque novo): segue pro download.
        }
    }

    try {
        triggerDownload(blob, filename);
    } catch {
        window.open(url, '_blank');
    }
}
