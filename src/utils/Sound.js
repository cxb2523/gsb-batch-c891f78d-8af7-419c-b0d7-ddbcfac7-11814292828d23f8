class Sound {

    constructor(path) {
        const isSafari = !!navigator.userAgent.match(/safari/i) && !navigator.userAgent.match(/chrome/i) && typeof document.body.style.webkitFilter !== "undefined"
        const AudioContext = window.AudioContext || window.webkitAudioContext || window.MozAudioContext
        this.audioContext = new AudioContext()
        this.disposed = false
        if (isSafari) {
            this.isSafariFixed = false
            this.boundSafariFix = this.safariFix.bind(this)
            window.addEventListener('click', this.boundSafariFix, false)
        }
        this.loadSound(path)
    }

    safariFix() {
        if (this.disposed) return
        if (this.isSafariFixed) {
            window.removeEventListener('click', this.boundSafariFix, false)
            return
        }
        // create empty buffer, connect to speakers and play the file
        var buffer = this.audioContext.createBuffer(1, 1, 22050)
        var source = this.audioContext.createBufferSource()
        source.buffer = buffer
        source.connect(this.audioContext.destination)
        source.start(0)
        this.isSafariFixed = true
    }

    async loadSound(path) {
        this.recorderNode = this.audioContext.createGain()
        this.recorderNode.gain.value = 1
        this.buffer = null
        this.path = path
        const response = await fetch(path)
        const arrayBuffer = await response.arrayBuffer()
        if (this.disposed) return
        const audioBuffer = await this.decodeAudioDataAsync(
            this.audioContext, arrayBuffer
        )
        if (this.disposed) return
        this.buffer = audioBuffer
    }

    decodeAudioDataAsync(audioContext, arrayBuffer) {
        return new Promise((resolve, reject) => {
            audioContext.decodeAudioData(
                arrayBuffer,
                buffer => resolve(buffer),
                e => reject(e)
            )
        })
    }

    play(gainValue = 1, rateValue = 1) {
        if (this.disposed || !this.buffer || !this.audioContext || this.audioContext.state === 'closed') return
        this.audioContext.resume()
        const gain = this.audioContext.createGain()
        const sound = this.audioContext.createBufferSource()
        gain.gain.value = gainValue
        sound.playbackRate.value = rateValue
        sound.buffer = this.buffer
        sound.connect(gain)
        gain.connect(this.recorderNode)
        gain.connect(this.audioContext.destination)
        sound.start(0)
    }

    dispose() {
        if (this.disposed) return
        this.disposed = true
        if (this.boundSafariFix) {
            window.removeEventListener('click', this.boundSafariFix, false)
            this.boundSafariFix = null
        }
        this.buffer = null
        if (this.recorderNode) {
            this.recorderNode.disconnect()
            this.recorderNode = null
        }
        if (this.audioContext && this.audioContext.state !== 'closed') {
            this.audioContext.close()
        }
        this.audioContext = null
    }
}

export default Sound
