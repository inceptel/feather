import { Plus } from 'lucide-solid'

export function AttachButton(props: { buttonClass: string; onFiles: (files: File[]) => void }) {
  let input!: HTMLInputElement
  return <>
    <input ref={input} type="file" multiple hidden onChange={() => {
      if (input.files?.length) props.onFiles(Array.from(input.files))
      input.value = ''
    }}/>
    <button type="button" class={props.buttonClass} title="Attach files" aria-label="Attach files" onClick={() => input.click()}>
      <Plus size={20}/>
    </button>
  </>
}
