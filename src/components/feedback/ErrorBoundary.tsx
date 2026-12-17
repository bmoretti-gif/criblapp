import { Component,type ReactNode } from 'react';
import { ErrorState } from '../shared';
export class ErrorBoundary extends Component<{children:ReactNode;moduleTitle?:string},{error:string|null}> {
 state:{error:string|null}={error:null};
 static getDerivedStateFromError(error:Error) {return {error:error.message};}
 render() {return this.state.error?<ErrorState error={{kind:'unknown',message:'This workspace could not render.',detail:this.state.error,remedy:'Try reopening this workspace.'}} onRetry={()=>this.setState({error:null})}/>:this.props.children;}
}
